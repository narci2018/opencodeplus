export * as ChannelManager from "./manager.js"

import { Context, Effect, Layer } from "effect"
import { makeGlobalNode, tags } from "@opencode/util/effect/app-node"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Agent } from "../agent.js"
import { Instance } from "../instance/service.js"
import { Model } from "../model.js"
import { Permission } from "../permission.js"
import { Project } from "../project.js"
import { Session } from "../session.js"
import { SessionExecution } from "../session/execution.js"
import { SessionMessage } from "../session/message.js"
import { SessionSchema } from "../session/schema.js"
import { ChannelConfig, type ChannelPlatform, type ChannelsStore } from "./config.js"
import { FeishuBridge, type FeishuCardAction, type IncomingFeishuMessage } from "./feishu.js"
import { WechatChannel, WechatBridge, type IncomingWechatMessage } from "./wechat.js"

export interface ChannelRuntimeStatus {
  readonly store: ChannelsStore
  readonly wechatStatus: { readonly running: boolean; readonly lastError: string | null }
  readonly feishuStatus: { readonly running: boolean; readonly lastError: string | null }
}

export interface Interface {
  readonly boot: Effect.Effect<void>
  readonly stopAll: Effect.Effect<void>
  readonly getStatus: Effect.Effect<ChannelRuntimeStatus>
  readonly updateWechatConfig: (patch: {
    readonly enabled?: boolean
    readonly allowlistOnly?: boolean
    readonly allowedUsers?: readonly string[]
    readonly defaultProjectId?: string | null
    readonly autoPermission?: boolean
  }) => Effect.Effect<ChannelRuntimeStatus>
  readonly updateFeishuConfig: (patch: {
    readonly enabled?: boolean
    readonly allowlistOnly?: boolean
    readonly allowedUsers?: readonly string[]
    readonly appId?: string
    readonly appSecret?: string
    readonly defaultProjectId?: string | null
    readonly autoPermission?: boolean
  }) => Effect.Effect<ChannelRuntimeStatus>
  readonly addAllowedUser: (platform: ChannelPlatform, userId: string) => Effect.Effect<ChannelRuntimeStatus>
  readonly removeAllowedUser: (platform: ChannelPlatform, userId: string) => Effect.Effect<ChannelRuntimeStatus>
  readonly startWechatQrLogin: () => Effect.Effect<WechatChannel.WechatQrLoginStart, Error>
  readonly pollWechatQrStatus: (qrcode: string) => Effect.Effect<WechatChannel.WechatQrPollResult, Error>
  readonly logoutWechat: () => Effect.Effect<ChannelRuntimeStatus>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/ChannelManager") {}

interface PendingPermEntry {
  readonly session: SessionSchema.Info
  readonly requestID: Permission.ID
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const projects = yield* Project.Service
    const sessions = yield* Session.Service
    const execution = yield* SessionExecution.Service
    const instances = yield* Instance.Service
    const runPromise = Effect.runPromiseWith(
      yield* Effect.context<Project.Service | Session.Service | SessionExecution.Service | Instance.Service>(),
    )

    const pendingPermissions = new Map<string, PendingPermEntry>()
    const activeRuns = new Set<string>()
    let exitRegistered = false

    const replyUser = async (
      platform: ChannelPlatform,
      targetId: string,
      text: string,
      contextToken?: string,
    ) => {
      if (platform === "wechat") {
        await wechatBridge.sendText(targetId, text, contextToken).catch(() => undefined)
      } else {
        await feishuBridge.sendText(targetId, text).catch(() => undefined)
      }
    }

    const resolveActiveProject = Effect.fnUntraced(function* (platform: ChannelPlatform, userId: string) {
      const store = ChannelConfig.read()
      const route = ChannelConfig.getUserRoute(platform, userId)
      const list = yield* projects.list({})
      if (list.length === 0) return undefined

      const targetId = route.projectId ?? store[platform].defaultProjectId
      const matched = targetId ? list.find((p) => p.id === targetId) : undefined
      return matched ?? list[0]
    })

    const resolveActiveSession = Effect.fnUntraced(function* (
      platform: ChannelPlatform,
      userId: string,
      project: Project.Info,
    ) {
      const route = ChannelConfig.getUserRoute(platform, userId)
      if (route.sessionId) {
        const existing = yield* sessions
          .get(SessionSchema.ID.make(route.sessionId))
          .pipe(Effect.orElseSucceed(() => undefined))
        if (existing && existing.projectID === project.id) return existing
      }

      const listed = yield* sessions
        .list({ project: project.id, limit: 15 })
        .pipe(Effect.orElseSucceed(() => ({ data: [] as SessionSchema.Info[], cursor: {} })))
      if (listed.data.length > 0) {
        const picked = listed.data[0]!
        ChannelConfig.setUserRoute(platform, userId, { projectId: project.id, sessionId: picked.id })
        return picked
      }

      const created = yield* sessions.create({
        location: { directory: project.canonical },
        title: `${platform === "wechat" ? "微信" : "飞书"}远程会话`,
      })
      ChannelConfig.setUserRoute(platform, userId, { projectId: project.id, sessionId: created.id })
      return created
    })

    const handlePermissionReply = async (
      platform: ChannelPlatform,
      userId: string,
      targetId: string,
      reply: "once" | "always" | "reject",
      explicitRequestId?: string,
      contextToken?: string,
    ) => {
      const userKey = `${platform}:${userId}`
      const entry = pendingPermissions.get(userKey)
      const requestID = explicitRequestId ? Permission.ID.make(explicitRequestId) : entry?.requestID
      if (!entry || !requestID) {
        await replyUser(platform, targetId, "当前没有待审批的权限请求。", contextToken)
        return
      }
      pendingPermissions.delete(userKey)
      await runPromise(
        Permission.Service.use((perm) => perm.reply({ requestID, reply })).pipe(
          instances.provide(entry.session),
          Effect.orElseSucceed(() => undefined),
        ),
      )
      const label = reply === "once" ? "已允许本次执行" : reply === "always" ? "已设置始终允许" : "已拒绝执行"
      await replyUser(platform, targetId, `✅ ${label}`, contextToken)
    }

    const handleCommand = async (
      platform: ChannelPlatform,
      userId: string,
      targetId: string,
      rawText: string,
      contextToken?: string,
    ): Promise<boolean> => {
      const trimmed = rawText.trim()
      if (!trimmed.startsWith("/")) {
        const userKey = `${platform}:${userId}`
        if (pendingPermissions.has(userKey) && (trimmed === "1" || trimmed === "2" || trimmed === "3")) {
          const map = { "1": "once", "2": "always", "3": "reject" } as const
          await handlePermissionReply(platform, userId, targetId, map[trimmed], undefined, contextToken)
          return true
        }
        return false
      }

      const parts = trimmed.split(/\s+/)
      const cmd = parts[0]!.toLowerCase()
      const arg = parts.slice(1).join(" ").trim()

      if (cmd === "/allow" || cmd === "/yes") {
        await handlePermissionReply(platform, userId, targetId, "once", undefined, contextToken)
        return true
      }
      if (cmd === "/always") {
        await handlePermissionReply(platform, userId, targetId, "always", undefined, contextToken)
        return true
      }
      if (cmd === "/deny" || cmd === "/no") {
        await handlePermissionReply(platform, userId, targetId, "reject", undefined, contextToken)
        return true
      }

      if (cmd === "/help" || cmd === "/h") {
        const statusText = await runPromise(
          Effect.gen(function* () {
            const proj = yield* resolveActiveProject(platform, userId)
            const sess = proj ? yield* resolveActiveSession(platform, userId, proj) : undefined
            const route = ChannelConfig.getUserRoute(platform, userId)
            const store = ChannelConfig.read()
            const autoPerm = route.autoPermission ?? store[platform].autoPermission
            return [
              "🤖 OpenCode 远程控制指令手册",
              "",
              `• 当前项目: ${proj ? `${proj.name || proj.canonical} (${proj.canonical})` : "未找到项目"}`,
              `• 当前会话: ${sess ? `${sess.title || sess.id} [${sess.id.slice(0, 12)}]` : "无"}`,
              `• 当前智能体: ${route.agent || "默认"}`,
              `• 当前模型: ${route.model || "默认"}`,
              `• 自动审批权限: ${autoPerm ? "开启" : "关闭"}`,
              "",
              "常用控制指令：",
              "/projects 或 /workspace — 列出所有项目",
              "/project <编号|名称> — 切换项目",
              "/sessions 或 /session — 列出当前项目会话",
              "/session new [标题] 或 /new [标题] — 新建会话",
              "/session <编号|ID> — 切换会话",
              "/history [条数] — 查看最近对话",
              "/agents 或 /agent <名称> — 查看/切换智能体",
              "/models 或 /model <provider/model> — 查看/切换模型",
              "/auto-permission [on|off] — 切换自动审批权限",
              "/stop — 中止当前任务",
              "/compact — 压缩当前会话上下文",
              "/allow | /always | /deny — 审批工具权限",
              "",
              "直接发送非指令消息即可向当前项目会话提问或下达开发任务。",
            ].join("\n")
          }),
        )
        await replyUser(platform, targetId, statusText, contextToken)
        return true
      }

      if (cmd === "/projects" || cmd === "/workspace" || cmd === "/workspaces") {
        const text = await runPromise(
          Effect.gen(function* () {
            const list = yield* projects.list({})
            if (list.length === 0) return "暂无已注册项目，请先在桌面端打开一个项目目录。"
            const active = yield* resolveActiveProject(platform, userId)
            if (!arg) {
              const lines = list.map((p, idx) => {
                const mark = active?.id === p.id ? " ✓ [当前]" : ""
                return `[${idx + 1}] ${p.name || p.canonical}${mark}\n    路径: ${p.canonical}`
              })
              return `📁 项目列表（发送 /project <编号或名称> 切换）：\n\n${lines.join("\n")}`
            }
            const index = Number(arg)
            const found =
              Number.isInteger(index) && index >= 1 && index <= list.length
                ? list[index - 1]
                : list.find(
                    (p) =>
                      p.id === arg ||
                      p.name?.toLowerCase() === arg.toLowerCase() ||
                      p.canonical.toLowerCase().includes(arg.toLowerCase()),
                  )
            if (!found) return `未找到匹配项目: ${arg}`
            ChannelConfig.setUserRoute(platform, userId, { projectId: found.id, sessionId: undefined })
            const sess = yield* resolveActiveSession(platform, userId, found)
            return `✅ 已切换项目：${found.name || found.canonical}\n当前会话：${sess.title || sess.id} [${sess.id.slice(0, 12)}]`
          }),
        )
        await replyUser(platform, targetId, text, contextToken)
        return true
      }

      if (cmd === "/project") {
        return handleCommand(
          platform,
          userId,
          targetId,
          arg ? `/projects ${arg}` : "/projects",
          contextToken,
        )
      }

      if (cmd === "/new") {
        const text = await runPromise(
          Effect.gen(function* () {
            const proj = yield* resolveActiveProject(platform, userId)
            if (!proj) return "暂无可用项目，请先打开一个项目。"
            const created = yield* sessions.create({
              location: { directory: proj.canonical },
              title: arg || `${platform === "wechat" ? "微信" : "飞书"}会话 ${new Date().toLocaleTimeString()}`,
            })
            ChannelConfig.setUserRoute(platform, userId, { projectId: proj.id, sessionId: created.id })
            return `✅ 已在项目「${proj.name || proj.canonical}」创建并切换至新会话：\n${created.title || created.id} [${created.id.slice(0, 12)}]`
          }),
        )
        await replyUser(platform, targetId, text, contextToken)
        return true
      }

      if (cmd === "/sessions" || cmd === "/session") {
        if (arg.toLowerCase().startsWith("new")) {
          const title = arg.slice(3).trim()
          return handleCommand(platform, userId, targetId, title ? `/new ${title}` : "/new", contextToken)
        }
        const text = await runPromise(
          Effect.gen(function* () {
            const proj = yield* resolveActiveProject(platform, userId)
            if (!proj) return "暂无可用项目。"
            const listed = yield* sessions
              .list({ project: proj.id, limit: 15 })
              .pipe(Effect.orElseSucceed(() => ({ data: [] as SessionSchema.Info[], cursor: {} })))
            if (listed.data.length === 0) return "当前项目暂无会话，请发送 /new 创建。"
            const current = yield* resolveActiveSession(platform, userId, proj)
            if (!arg) {
              const lines = listed.data.map((s, idx) => {
                const mark = s.id === current.id ? " ✓ [当前]" : ""
                return `[${idx + 1}] ${s.title || s.id}${mark} (${s.id.slice(0, 12)})`
              })
              return `💬 「${proj.name || proj.canonical}」会话列表（/session <编号> 切换，/new 新建）：\n\n${lines.join("\n")}`
            }
            const index = Number(arg)
            const found =
              Number.isInteger(index) && index >= 1 && index <= listed.data.length
                ? listed.data[index - 1]
                : listed.data.find((s) => s.id === arg || s.id.startsWith(arg) || (s.title ?? "").includes(arg))
            if (!found) return `未找到匹配会话: ${arg}`
            ChannelConfig.setUserRoute(platform, userId, { projectId: proj.id, sessionId: found.id })
            return `✅ 已切换至会话：${found.title || found.id} [${found.id.slice(0, 12)}]`
          }),
        )
        await replyUser(platform, targetId, text, contextToken)
        return true
      }

      if (cmd === "/history") {
        const count = Math.min(20, Math.max(2, Number(arg) || 6))
        const text = await runPromise(
          Effect.gen(function* () {
            const proj = yield* resolveActiveProject(platform, userId)
            if (!proj) return "暂无可用项目。"
            const sess = yield* resolveActiveSession(platform, userId, proj)
            const msgs = yield* sessions
              .messages({ sessionID: sess.id, order: "desc", limit: count })
              .pipe(Effect.orElseSucceed(() => []))
            const recent = [...msgs].reverse()
            if (recent.length === 0) return "当前会话暂无消息记录。"
            return recent
              .map((m) => {
                if (m.type === "user") {
                  return `👤 用户:\n${m.text.slice(0, 500)}`
                }
                if (m.type === "assistant") {
                  const content = m.content
                    .filter((p) => p.type === "text")
                    .map((p) => p.text)
                    .join("\n")
                    .trim()
                  return `🤖 助手:\n${content.slice(0, 500) || "[工具调用/非文本内容]"}`
                }
                return null
              })
              .filter((item): item is string => item !== null)
              .join("\n\n---\n\n")
          }),
        )
        await replyUser(platform, targetId, text || "当前会话暂无文本对话记录。", contextToken)
        return true
      }

      if (cmd === "/agents" || cmd === "/agent") {
        const text = await runPromise(
          Effect.gen(function* () {
            const proj = yield* resolveActiveProject(platform, userId)
            if (!proj) return "暂无可用项目。"
            const sess = yield* resolveActiveSession(platform, userId, proj)
            const list = yield* Agent.Service.use((a) => a.list()).pipe(
              instances.provide(sess),
              Effect.orElseSucceed(() => [] as Agent.Info[]),
            )
            const primary = list.filter((a) => a.mode !== "subagent" && !a.hidden)
            if (!arg) {
              const current = ChannelConfig.getUserRoute(platform, userId).agent
              return `🧠 可用智能体（发送 /agent <名称> 切换）：\n\n${primary
                .map((a) => `• ${a.name}${current === a.name ? " ✓" : ""}`)
                .join("\n")}`
            }
            const found = primary.find((a) => a.name.toLowerCase() === arg.toLowerCase())
            if (!found) return `未找到智能体: ${arg}`
            ChannelConfig.setUserRoute(platform, userId, { agent: found.name })
            yield* sessions
              .switchAgent({ sessionID: sess.id, agent: found.id })
              .pipe(Effect.orElseSucceed(() => undefined))
            return `✅ 已切换智能体为: ${found.name}`
          }),
        )
        await replyUser(platform, targetId, text, contextToken)
        return true
      }

      if (cmd === "/models" || cmd === "/model") {
        const text = await runPromise(
          Effect.gen(function* () {
            const proj = yield* resolveActiveProject(platform, userId)
            if (!proj) return "暂无可用项目。"
            const sess = yield* resolveActiveSession(platform, userId, proj)
            const models = yield* Model.Service.use((m) => m.available()).pipe(
              instances.provide(sess),
              Effect.orElseSucceed(() => [] as readonly Model.Info[]),
            )
            if (!arg) {
              const lines = models.slice(0, 25).map((m) => `• ${m.providerID}/${m.id} (${m.name})`)
              return `📦 可用模型（发送 /model providerID/modelID 切换）：\n\n${lines.join("\n") || "暂无可用模型"}`
            }
            const slash = arg.indexOf("/")
            if (slash <= 0) return "格式错误，请使用: /model providerID/modelID"
            const providerID = arg.slice(0, slash)
            const modelID = arg.slice(slash + 1)
            ChannelConfig.setUserRoute(platform, userId, { model: arg })
            yield* sessions
              .switchModel({ sessionID: sess.id, model: { providerID: providerID as never, id: modelID as never } })
              .pipe(Effect.orElseSucceed(() => undefined))
            return `✅ 已切换模型为: ${arg}`
          }),
        )
        await replyUser(platform, targetId, text, contextToken)
        return true
      }

      if (cmd === "/auto-permission") {
        const current =
          ChannelConfig.getUserRoute(platform, userId).autoPermission ?? ChannelConfig.read()[platform].autoPermission
        const next = arg === "on" ? true : arg === "off" ? false : !current
        ChannelConfig.setUserRoute(platform, userId, { autoPermission: next })
        await replyUser(platform, targetId, `🔐 自动审批权限已${next ? "开启" : "关闭"}`, contextToken)
        return true
      }

      if (cmd === "/stop") {
        const text = await runPromise(
          Effect.gen(function* () {
            const proj = yield* resolveActiveProject(platform, userId)
            if (!proj) return "暂无可用项目。"
            const sess = yield* resolveActiveSession(platform, userId, proj)
            yield* execution.interrupt(sess.id).pipe(Effect.orElseSucceed(() => undefined))
            return `⏹ 已请求中止会话「${sess.title || sess.id}」的当前任务。`
          }),
        )
        await replyUser(platform, targetId, text, contextToken)
        return true
      }

      if (cmd === "/compact") {
        const text = await runPromise(
          Effect.gen(function* () {
            const proj = yield* resolveActiveProject(platform, userId)
            if (!proj) return "暂无可用项目。"
            const sess = yield* resolveActiveSession(platform, userId, proj)
            yield* sessions.compact({ sessionID: sess.id }).pipe(Effect.orElseSucceed(() => undefined))
            return `🗜️ 已提交会话「${sess.title || sess.id}」的上下文压缩任务。`
          }),
        )
        await replyUser(platform, targetId, text, contextToken)
        return true
      }

      return false
    }

    const executePrompt = async (
      platform: ChannelPlatform,
      userId: string,
      targetId: string,
      text: string,
      contextToken?: string,
    ) => {
      const userKey = `${platform}:${userId}`
      if (activeRuns.has(userKey)) {
        await replyUser(platform, targetId, "⏳ 当前会话仍有任务正在执行，请稍候或发送 /stop 中止。", contextToken)
        return
      }
      activeRuns.add(userKey)
      let feishuCardId: string | null = null

      try {
        const userMessageID = SessionMessage.ID.create()
        const resolved = await runPromise(
          Effect.gen(function* () {
            const proj = yield* resolveActiveProject(platform, userId)
            if (!proj) return undefined
            const sess = yield* resolveActiveSession(platform, userId, proj)
            const route = ChannelConfig.getUserRoute(platform, userId)
            const slash = route.model?.indexOf("/") ?? -1
            const modelRef =
              route.model && slash > 0
                ? {
                    providerID: route.model.slice(0, slash) as never,
                    id: route.model.slice(slash + 1) as never,
                  }
                : undefined

            yield* sessions.prompt({
              sessionID: sess.id,
              id: userMessageID,
              text,
              ...(route.agent ? { agent: route.agent as never } : {}),
              ...(modelRef ? { model: modelRef } : {}),
            })

            return { proj, sess }
          }),
        )

        if (!resolved) {
          await replyUser(platform, targetId, "当前没有可用的项目，请先在桌面端打开至少一个项目目录。", contextToken)
          return
        }

        if (platform === "feishu") {
          feishuCardId = await feishuBridge
            .sendCard(
              targetId,
              `OpenCode · ${resolved.proj.name || resolved.proj.canonical}`,
              `⏳ 正在处理您的请求...\n\n> 会话: ${resolved.sess.title || resolved.sess.id}`,
            )
            .catch(() => null)
        }

        const notifiedRequests = new Set<string>()
        let settled = false
        const waitPromise = runPromise(sessions.wait(resolved.sess.id)).finally(() => {
          settled = true
        })

        while (!settled) {
          await Promise.race([waitPromise, new Promise((r) => setTimeout(r, 800))])
          if (settled) break

          const perms = await runPromise(
            Permission.Service.use((p) => p.forSession(resolved.sess.id)).pipe(
              instances.provide(resolved.sess),
              Effect.orElseSucceed(() => [] as ReadonlyArray<Permission.Request>),
            ),
          )
          const route = ChannelConfig.getUserRoute(platform, userId)
          const autoPerm = route.autoPermission ?? ChannelConfig.read()[platform].autoPermission
          for (const req of perms) {
            if (notifiedRequests.has(req.id)) continue
            notifiedRequests.add(req.id)
            if (autoPerm) {
              await runPromise(
                Permission.Service.use((p) => p.reply({ requestID: req.id, reply: "once" })).pipe(
                  instances.provide(resolved.sess),
                  Effect.orElseSucceed(() => undefined),
                ),
              )
              continue
            }
            pendingPermissions.set(userKey, {
              session: resolved.sess,
              requestID: req.id,
            })
            const permBody = `⚠️ 需要授权执行操作：\n• 动作: ${req.action}\n• 资源: ${req.resources.join(", ") || "无"}\n\n请确认是否允许继续执行。`
            if (platform === "feishu") {
              await feishuBridge.sendCard(targetId, "OpenCode 权限审批", permBody, req.id).catch(() => undefined)
            } else {
              await replyUser(
                platform,
                targetId,
                `${permBody}\n回复 1 或 /allow 允许本次，2 或 /always 始终允许，3 或 /deny 拒绝。`,
                contextToken,
              )
            }
          }
        }

        const afterMsgs = await runPromise(
          sessions.messages({ sessionID: resolved.sess.id, order: "desc", limit: 50 }).pipe(Effect.orElseSucceed(() => [])),
        )
        const userIndex = afterMsgs.findIndex((m) => m.id === userMessageID)
        // `afterMsgs` is newest-first; messages before `userIndex` (reversed) are the assistant replies to this prompt.
        const turnMessages = userIndex >= 0 ? afterMsgs.slice(0, userIndex).reverse() : afterMsgs.slice(0, 1)
        const newAssistantMsgs = turnMessages.filter((m) => m.type === "assistant")

        const replyText =
          newAssistantMsgs
            .map((m) =>
              m.content
                .filter((p) => p.type === "text")
                .map((p) => p.text)
                .join("\n")
                .trim(),
            )
            .filter(Boolean)
            .join("\n\n") || "✅ 任务已执行完成（无文本输出）。"

        if (platform === "feishu" && feishuCardId) {
          await feishuBridge
            .updateCard(feishuCardId, `OpenCode · ${resolved.proj.name || resolved.proj.canonical}`, replyText)
            .catch(async () => {
              await feishuBridge.sendText(targetId, replyText).catch(() => undefined)
            })
        } else {
          await replyUser(platform, targetId, replyText, contextToken)
        }
      } catch (error) {
        const msg = `❌ 执行出错: ${error instanceof Error ? error.message : String(error)}`
        if (platform === "feishu" && feishuCardId) {
          await feishuBridge.updateCard(feishuCardId, "OpenCode 执行失败", msg).catch(() => undefined)
        } else {
          await replyUser(platform, targetId, msg, contextToken)
        }
      } finally {
        activeRuns.delete(userKey)
      }
    }

    const handleIncoming = async (input: {
      readonly platform: ChannelPlatform
      readonly userId: string
      readonly targetId: string
      readonly text: string
      readonly contextToken?: string
    }) => {
      if (!ChannelConfig.isUserAllowed(input.platform, input.userId)) {
        ChannelConfig.recordVisitor(input.platform, input.userId, input.text)
        await replyUser(
          input.platform,
          input.targetId,
          `⛔ 未授权访问。\n您的用户 ID 为: ${input.userId}\n请联系管理员在 OpenCode「设置 → 远程控制」中将此 ID 添加到允许列表。`,
          input.contextToken,
        )
        return
      }

      const handled = await handleCommand(
        input.platform,
        input.userId,
        input.targetId,
        input.text,
        input.contextToken,
      )
      if (handled) return
      await executePrompt(input.platform, input.userId, input.targetId, input.text, input.contextToken)
    }

    const wechatBridge = new WechatBridge((msg: IncomingWechatMessage) =>
      handleIncoming({
        platform: "wechat",
        userId: msg.userId,
        targetId: msg.userId,
        text: msg.text,
        contextToken: msg.contextToken,
      }),
    )

    const feishuBridge = new FeishuBridge(
      (msg: IncomingFeishuMessage) =>
        handleIncoming({
          platform: "feishu",
          userId: msg.userId,
          targetId: msg.chatId,
          text: msg.text,
        }),
      async (evt: FeishuCardAction) => {
        if (!ChannelConfig.isUserAllowed("feishu", evt.userId)) return
        const reply = evt.action === "always" ? "always" : evt.action === "reject" ? "reject" : "once"
        await handlePermissionReply("feishu", evt.userId, evt.chatId, reply, evt.requestId)
        await feishuBridge
          .updateCard(
            evt.messageId,
            "OpenCode 权限审批",
            reply === "reject" ? "❌ 已拒绝该操作" : "✅ 已批准并继续执行",
          )
          .catch(() => undefined)
      },
    )

    const statusSnapshot = (): ChannelRuntimeStatus => ({
      store: ChannelConfig.read(),
      wechatStatus: wechatBridge.status,
      feishuStatus: feishuBridge.status,
    })

    const syncRuntime = () => {
      const store = ChannelConfig.read()
      if (store.wechat.enabled && store.wechat.botToken) wechatBridge.start()
      else wechatBridge.stop()

      if (store.feishu.enabled && store.feishu.appId.trim() && store.feishu.appSecret.trim()) {
        feishuBridge.stop()
        feishuBridge.start()
      } else {
        feishuBridge.stop()
      }
    }

    return Service.of({
      boot: Effect.sync(() => {
        if (!exitRegistered) {
          exitRegistered = true
          process.once("exit", () => {
            wechatBridge.stop()
            feishuBridge.stop()
          })
        }
        syncRuntime()
      }),
      stopAll: Effect.sync(() => {
        wechatBridge.stop()
        feishuBridge.stop()
      }),
      getStatus: Effect.sync(statusSnapshot),
      updateWechatConfig: (patch) =>
        Effect.sync(() => {
          const current = ChannelConfig.read()
          ChannelConfig.write({
            ...current,
            wechat: {
              ...current.wechat,
              ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
              ...(patch.allowlistOnly !== undefined ? { allowlistOnly: patch.allowlistOnly } : {}),
              ...(patch.allowedUsers !== undefined ? { allowedUsers: [...new Set(patch.allowedUsers)] } : {}),
              ...(patch.defaultProjectId !== undefined ? { defaultProjectId: patch.defaultProjectId } : {}),
              ...(patch.autoPermission !== undefined ? { autoPermission: patch.autoPermission } : {}),
            },
          })
          const next = ChannelConfig.read()
          if (next.wechat.enabled && next.wechat.botToken) wechatBridge.start()
          else wechatBridge.stop()
          return statusSnapshot()
        }),
      updateFeishuConfig: (patch) =>
        Effect.sync(() => {
          const current = ChannelConfig.read()
          ChannelConfig.write({
            ...current,
            feishu: {
              ...current.feishu,
              ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
              ...(patch.allowlistOnly !== undefined ? { allowlistOnly: patch.allowlistOnly } : {}),
              ...(patch.allowedUsers !== undefined ? { allowedUsers: [...new Set(patch.allowedUsers)] } : {}),
              ...(patch.appId !== undefined ? { appId: patch.appId } : {}),
              ...(patch.appSecret !== undefined ? { appSecret: patch.appSecret } : {}),
              ...(patch.defaultProjectId !== undefined ? { defaultProjectId: patch.defaultProjectId } : {}),
              ...(patch.autoPermission !== undefined ? { autoPermission: patch.autoPermission } : {}),
            },
          })
          const next = ChannelConfig.read()
          feishuBridge.stop()
          if (next.feishu.enabled && next.feishu.appId.trim() && next.feishu.appSecret.trim()) {
            feishuBridge.start()
          }
          return statusSnapshot()
        }),
      addAllowedUser: (platform, userId) =>
        Effect.sync(() => {
          const trimmed = userId.trim()
          if (!trimmed) return statusSnapshot()
          const current = ChannelConfig.read()
          const list = current[platform].allowedUsers
          const nextUsers = list.includes(trimmed) ? list : [...list, trimmed]
          ChannelConfig.write({
            ...current,
            [platform]: { ...current[platform], allowedUsers: nextUsers },
            recentVisitors: current.recentVisitors.filter((v) => !(v.platform === platform && v.userId === trimmed)),
          })
          return statusSnapshot()
        }),
      removeAllowedUser: (platform, userId) =>
        Effect.sync(() => {
          const current = ChannelConfig.read()
          ChannelConfig.write({
            ...current,
            [platform]: {
              ...current[platform],
              allowedUsers: current[platform].allowedUsers.filter((id) => id !== userId),
            },
          })
          return statusSnapshot()
        }),
      startWechatQrLogin: () =>
        Effect.tryPromise({
          try: () => WechatChannel.startQrLogin(ChannelConfig.read().wechat.baseUrl),
          catch: (e) => (e instanceof Error ? e : new Error(String(e))),
        }),
      pollWechatQrStatus: (qrcode) =>
        Effect.tryPromise({
          try: async () => {
            const current = ChannelConfig.read()
            const result = await WechatChannel.pollQrStatus(qrcode, current.wechat.baseUrl)
            if (result.status === "confirmed" && result.botToken) {
              const latest = ChannelConfig.read()
              const existingUsers = latest.wechat.allowedUsers
              const nextUsers =
                result.userId && !existingUsers.includes(result.userId)
                  ? [...existingUsers, result.userId]
                  : existingUsers
              ChannelConfig.write({
                ...latest,
                wechat: {
                  ...latest.wechat,
                  enabled: true,
                  botToken: result.botToken,
                  botId: result.botId ?? null,
                  baseUrl: result.baseUrl ?? latest.wechat.baseUrl,
                  allowedUsers: nextUsers,
                },
              })
              wechatBridge.stop()
              wechatBridge.start()
            }
            return result
          },
          catch: (e) => (e instanceof Error ? e : new Error(String(e))),
        }),
      logoutWechat: () =>
        Effect.sync(() => {
          wechatBridge.stop()
          const current = ChannelConfig.read()
          ChannelConfig.write({
            ...current,
            wechat: {
              ...current.wechat,
              enabled: false,
              botToken: null,
              botId: null,
              updatesBuf: "",
            },
          })
          return statusSnapshot()
        }),
    })
  }),
)

export const node: LayerNode.Provider<Service, never, typeof tags.values.global> = makeGlobalNode({
  service: Service,
  layer,
  deps: [Project.node, Session.node, SessionExecution.node, Instance.node],
})
