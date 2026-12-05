import { Component, For, Show, createEffect, createResource, createSignal, onCleanup } from "solid-js"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Select } from "@opencode/ui/select"
import { Switch } from "@opencode/ui/switch"
import { Tabs } from "@opencode/ui/tabs"
import { TextInput } from "@opencode/ui/text-input"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { SettingsList } from "@/settings/list"
import { SettingsRow } from "@/settings/row"
import { showToast } from "@/shell/notifications/toast"
import "@/settings/settings.css"

export const SettingsChannels: Component = () => {
  const language = useLanguage()
  const sdk = useServerSDK()
  const channelsApi = () => sdk.api.experimental["server.channels"]

  const [tab, setTab] = createSignal<"wechat" | "feishu">("wechat")
  const [status, { mutate, refetch }] = createResource(() => channelsApi().status())
  const [projects] = createResource(() => sdk.api.project.list().catch(() => []))

  // WeChat QR state
  const [qrState, setQrState] = createSignal<{ qrcode: string; qrDataUrl: string; phase: string } | null>(null)
  const [wechatUserInput, setWechatUserInput] = createSignal("")

  // Feishu form state
  const [appId, setAppId] = createSignal("")
  const [appSecret, setAppSecret] = createSignal("")
  const [feishuUserInput, setFeishuUserInput] = createSignal("")
  const [saving, setSaving] = createSignal(false)

  createEffect(() => {
    const feishu = status()?.store.feishu
    if (!feishu) return
    if (!appId() && feishu.appId) setAppId(feishu.appId)
    if (!appSecret() && feishu.appSecret) setAppSecret(feishu.appSecret)
  })

  let qrTimer: ReturnType<typeof setInterval> | undefined
  const stopQrPolling = () => {
    if (qrTimer) {
      clearInterval(qrTimer)
      qrTimer = undefined
    }
  }
  onCleanup(stopQrPolling)

  const startWechatLogin = async () => {
    stopQrPolling()
    try {
      const res = await channelsApi().wechatQrStart()
      setQrState({ qrcode: res.qrcode, qrDataUrl: res.qrDataUrl, phase: "请使用微信扫描下方二维码" })
      qrTimer = setInterval(async () => {
        const current = qrState()
        if (!current) {
          stopQrPolling()
          return
        }
        try {
          const poll = await channelsApi().wechatQrPoll({ qrcode: current.qrcode })
          if (poll.status === "scanned") {
            setQrState((prev) => (prev ? { ...prev, phase: "已扫码，请在手机上确认登录…" } : null))
          } else if (poll.status === "expired") {
            stopQrPolling()
            setQrState((prev) => (prev ? { ...prev, phase: "二维码已过期，请重新获取" } : null))
          } else if (poll.status === "confirmed") {
            stopQrPolling()
            setQrState(null)
            void refetch()
            showToast({
              variant: "success",
              icon: "circle-check",
              title: "微信登录成功",
              description: poll.userId ? `已自动授权账号 ${poll.userId}` : undefined,
            })
          }
        } catch {}
      }, 2000)
    } catch (error) {
      showToast({
        variant: "error",
        title: "获取微信二维码失败",
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const logoutWechat = async () => {
    try {
      mutate(await channelsApi().wechatLogout())
      showToast({ variant: "default", title: "已退出微信登录" })
    } catch (error) {
      showToast({
        variant: "error",
        title: "退出失败",
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const updateWechat = async (patch: Parameters<ReturnType<typeof channelsApi>["updateWechat"]>[0]) => {
    setSaving(true)
    try {
      mutate(await channelsApi().updateWechat(patch))
    } catch (error) {
      showToast({
        variant: "error",
        title: "更新微信配置失败",
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSaving(false)
    }
  }

  const updateFeishu = async (patch: Parameters<ReturnType<typeof channelsApi>["updateFeishu"]>[0]) => {
    setSaving(true)
    try {
      mutate(await channelsApi().updateFeishu(patch))
      showToast({ variant: "success", icon: "circle-check", title: "飞书配置已保存" })
    } catch (error) {
      showToast({
        variant: "error",
        title: "更新飞书配置失败",
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSaving(false)
    }
  }

  const addUser = async (platform: "wechat" | "feishu", userId: string) => {
    const trimmed = userId.trim()
    if (!trimmed) return
    try {
      mutate(await channelsApi().addUser({ platform, userId: trimmed }))
      if (platform === "wechat") setWechatUserInput("")
      else setFeishuUserInput("")
      showToast({ variant: "success", icon: "circle-check", title: `已添加授权用户 ${trimmed}` })
    } catch (error) {
      showToast({
        variant: "error",
        title: "添加用户失败",
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const removeUser = async (platform: "wechat" | "feishu", userId: string) => {
    try {
      mutate(await channelsApi().removeUser({ platform, userId }))
      showToast({ variant: "default", title: `已移除用户 ${userId}` })
    } catch (error) {
      showToast({
        variant: "error",
        title: "移除用户失败",
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const projectList = () => projects() ?? []
  const wechat = () => status()?.store.wechat
  const feishu = () => status()?.store.feishu
  const wechatVisitors = () => (status()?.store.recentVisitors ?? []).filter((v) => v.platform === "wechat")
  const feishuVisitors = () => (status()?.store.recentVisitors ?? []).filter((v) => v.platform === "feishu")

  return (
    <div class="settings-list-screen" data-action="settings-channels">
      <div class="settings-heading">
        <h1 class="settings-heading-title">{language.t("settings.channels.title")}</h1>
        <p class="settings-heading-description">{language.t("settings.channels.description")}</p>
      </div>

      <div class="settings-tab-body">
        <Tabs
          variant="pill"
          value={tab()}
          onChange={(val) => {
            if (val === "wechat" || val === "feishu") setTab(val)
          }}
          class="settings-subtabs"
        >
          <Tabs.List>
            <Tabs.Trigger value="wechat">微信远程控制</Tabs.Trigger>
            <Tabs.Trigger value="feishu">飞书远程控制</Tabs.Trigger>
          </Tabs.List>

          <Tabs.Content value="wechat">
            <SettingsList>
              <SettingsRow
                title="启用微信通道"
                description="通过微信 iLink 官方通道长轮询收发消息，远程控制多个项目和会话。"
              >
                <div class="flex items-center gap-3">
                  <span class="text-12-medium text-[var(--text-weak)]">
                    {status()?.wechatStatus.running
                      ? "● 运行中"
                      : wechat()?.botToken
                        ? "○ 已停用"
                        : "○ 未登录"}
                  </span>
                  <Switch
                    checked={Boolean(wechat()?.enabled)}
                    disabled={saving() || !wechat()?.botToken}
                    onChange={(enabled) => void updateWechat({ enabled })}
                  />
                </div>
              </SettingsRow>

              <SettingsRow
                title="微信账号授权"
                description={
                  wechat()?.botId
                    ? `当前已登录 Bot: ${wechat()?.botId}`
                    : "点击右侧按钮生成二维码，使用个人微信扫码登录。"
                }
              >
                <div class="flex items-center gap-2">
                  <Button size="small" variant="outline" onClick={() => void startWechatLogin()}>
                    {wechat()?.botToken ? "重新扫码登录" : "扫码登录微信"}
                  </Button>
                  <Show when={wechat()?.botToken}>
                    <Button size="small" variant="ghost" onClick={() => void logoutWechat()}>
                      退出登录
                    </Button>
                  </Show>
                </div>
              </SettingsRow>

              <Show when={qrState()}>
                {(qr) => (
                  <div class="flex flex-col items-center gap-2 rounded-lg border border-[var(--border-weak-base)] bg-[var(--surface-raised-base)] p-4">
                    <img
                      src={qr().qrDataUrl}
                      alt="微信登录二维码"
                      style={{ width: "200px", height: "200px", "border-radius": "8px" }}
                    />
                    <span class="text-12-medium text-[var(--text-strong)]">{qr().phase}</span>
                  </div>
                )}
              </Show>

              <SettingsRow title="默认项目" description="用户首次发消息时默认绑定的项目（可在微信中用 /project 随时切换）。">
                <div class="w-full sm:w-[300px]">
                  <Select
                    options={projectList()}
                    current={projectList().find((p) => p.id === wechat()?.defaultProjectId)}
                    value={(p) => p.id}
                    label={(p) => p.name || p.canonical}
                    placeholder="自动选择第一个项目"
                    placement="bottom-end"
                    gutter={6}
                    onSelect={(p) => void updateWechat({ defaultProjectId: p?.id ?? null })}
                  />
                </div>
              </SettingsRow>

              <SettingsRow
                title="自动审批工具权限"
                description="关闭时遇到高危操作会向微信推送确认提示（回复 1/2/3 或 /allow /always /deny）。"
              >
                <Switch
                  checked={Boolean(wechat()?.autoPermission)}
                  disabled={saving()}
                  onChange={(autoPermission) => void updateWechat({ autoPermission })}
                />
              </SettingsRow>

              <SettingsRow
                title="仅允许白名单用户"
                description="开启后仅下方允许列表中的多个指定微信用户可远程控制 OpenCode。"
              >
                <Switch
                  checked={wechat()?.allowlistOnly ?? true}
                  disabled={saving()}
                  onChange={(allowlistOnly) => void updateWechat({ allowlistOnly })}
                />
              </SettingsRow>

              <div class="rounded-lg border border-[var(--border-weak-base)] bg-[var(--surface-raised-base)] p-4">
                <div class="mb-2 text-13-medium text-[var(--text-strong)]">允许访问的微信用户列表</div>
                <div class="flex gap-2">
                  <div class="min-w-0 flex-1">
                    <TextInput
                      type="text"
                      appearance="base"
                      value={wechatUserInput()}
                      onInput={(e) => setWechatUserInput(e.currentTarget.value)}
                      placeholder="输入微信用户 ID（或让对方发一条消息后从下方一键授权）"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void addUser("wechat", wechatUserInput())
                      }}
                    />
                  </div>
                  <Button size="small" variant="contrast" onClick={() => void addUser("wechat", wechatUserInput())}>
                    添加用户
                  </Button>
                </div>

                <div class="mt-3 flex flex-wrap gap-2">
                  <Show
                    when={(wechat()?.allowedUsers.length ?? 0) > 0}
                    fallback={<span class="text-12-regular text-[var(--text-weaker)]">暂无白名单用户</span>}
                  >
                    <For each={wechat()?.allowedUsers ?? []}>
                      {(uid) => (
                        <div class="flex items-center gap-1.5 rounded-md border border-[var(--border-weak-base)] bg-[var(--surface-base)] px-2.5 py-1 text-12-medium">
                          <code>{uid}</code>
                          <IconButton
                            icon={<Icon name="close" size="small" />}
                            size="small"
                            variant="ghost"
                            aria-label="移除用户"
                            onClick={() => void removeUser("wechat", uid)}
                          />
                        </div>
                      )}
                    </For>
                  </Show>
                </div>

                <Show when={wechatVisitors().length > 0}>
                  <div class="mt-4 border-t border-[var(--border-weak-base)] pt-3">
                    <div class="mb-2 text-12-medium text-[var(--text-weak)]">最近被拦截的微信访客（点击一键授权）：</div>
                    <div class="flex flex-col gap-1.5">
                      <For each={wechatVisitors()}>
                        {(v) => (
                          <div class="flex items-center justify-between gap-2 rounded bg-[var(--surface-base)] px-2.5 py-1.5 text-12-regular">
                            <span class="truncate">
                              <code>{v.userId}</code> · {v.lastMessage}
                            </span>
                            <Button size="small" variant="outline" onClick={() => void addUser("wechat", v.userId)}>
                              允许接入
                            </Button>
                          </div>
                        )}
                      </For>
                    </div>
                  </div>
                </Show>
              </div>
            </SettingsList>
          </Tabs.Content>

          <Tabs.Content value="feishu">
            <SettingsList>
              <SettingsRow
                title="启用飞书长连接"
                description="通过飞书官方 WebSocket 长连接（无需公网 IP 或域名）收发消息与交互式卡片。"
              >
                <div class="flex items-center gap-3">
                  <span class="text-12-medium text-[var(--text-weak)]">
                    {status()?.feishuStatus.running ? "● 长连接在线" : "○ 未连接"}
                  </span>
                  <Switch
                    checked={Boolean(feishu()?.enabled)}
                    disabled={saving() || !appId().trim() || !appSecret().trim()}
                    onChange={(enabled) =>
                      void updateFeishu({ enabled, appId: appId().trim(), appSecret: appSecret().trim() })
                    }
                  />
                </div>
              </SettingsRow>

              <Show when={status()?.feishuStatus.lastError}>
                {(err) => (
                  <div class="rounded border border-[var(--border-critical-base)] bg-[var(--surface-critical-weak)] px-3 py-2 text-12-regular text-[var(--text-error)]">
                    飞书连接异常: {err()}
                  </div>
                )}
              </Show>

              <SettingsRow title="App ID" description="飞书开放平台自建应用的 App ID（cli_xxx）。">
                <div class="w-full sm:w-[300px]">
                  <TextInput
                    type="text"
                    appearance="base"
                    value={appId()}
                    onInput={(e) => setAppId(e.currentTarget.value)}
                    placeholder="cli_xxxxxxxxxxxxxxxx"
                  />
                </div>
              </SettingsRow>

              <SettingsRow title="App Secret" description="飞书开放平台自建应用的 App Secret。">
                <div class="flex w-full items-center gap-2 sm:w-[360px]">
                  <div class="min-w-0 flex-1">
                    <TextInput
                      type="password"
                      appearance="base"
                      value={appSecret()}
                      onInput={(e) => setAppSecret(e.currentTarget.value)}
                      placeholder="输入 App Secret"
                    />
                  </div>
                  <Button
                    size="small"
                    variant="contrast"
                    disabled={saving()}
                    onClick={() =>
                      void updateFeishu({
                        appId: appId().trim(),
                        appSecret: appSecret().trim(),
                        enabled: true,
                      })
                    }
                  >
                    保存并连接
                  </Button>
                </div>
              </SettingsRow>

              <SettingsRow title="默认项目" description="用户首次发消息时默认绑定的项目（可在飞书中用 /project 切换）。">
                <div class="w-full sm:w-[300px]">
                  <Select
                    options={projectList()}
                    current={projectList().find((p) => p.id === feishu()?.defaultProjectId)}
                    value={(p) => p.id}
                    label={(p) => p.name || p.canonical}
                    placeholder="自动选择第一个项目"
                    placement="bottom-end"
                    gutter={6}
                    onSelect={(p) => void updateFeishu({ defaultProjectId: p?.id ?? null })}
                  />
                </div>
              </SettingsRow>

              <SettingsRow
                title="自动审批工具权限"
                description="关闭时会在飞书聊天中推送带「允许本次 / 始终允许 / 拒绝」按钮的交互审批卡片。"
              >
                <Switch
                  checked={Boolean(feishu()?.autoPermission)}
                  disabled={saving()}
                  onChange={(autoPermission) => void updateFeishu({ autoPermission })}
                />
              </SettingsRow>

              <SettingsRow
                title="仅允许白名单用户"
                description="开启后仅下方允许列表中的多个指定飞书用户（open_id / user_id）可远程控制 OpenCode。"
              >
                <Switch
                  checked={feishu()?.allowlistOnly ?? true}
                  disabled={saving()}
                  onChange={(allowlistOnly) => void updateFeishu({ allowlistOnly })}
                />
              </SettingsRow>

              <div class="rounded-lg border border-[var(--border-weak-base)] bg-[var(--surface-raised-base)] p-4">
                <div class="mb-2 text-13-medium text-[var(--text-strong)]">允许访问的飞书用户列表</div>
                <div class="flex gap-2">
                  <div class="min-w-0 flex-1">
                    <TextInput
                      type="text"
                      appearance="base"
                      value={feishuUserInput()}
                      onInput={(e) => setFeishuUserInput(e.currentTarget.value)}
                      placeholder="输入飞书 open_id (ou_...) 或 user_id"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void addUser("feishu", feishuUserInput())
                      }}
                    />
                  </div>
                  <Button size="small" variant="contrast" onClick={() => void addUser("feishu", feishuUserInput())}>
                    添加用户
                  </Button>
                </div>

                <div class="mt-3 flex flex-wrap gap-2">
                  <Show
                    when={(feishu()?.allowedUsers.length ?? 0) > 0}
                    fallback={<span class="text-12-regular text-[var(--text-weaker)]">暂无白名单用户</span>}
                  >
                    <For each={feishu()?.allowedUsers ?? []}>
                      {(uid) => (
                        <div class="flex items-center gap-1.5 rounded-md border border-[var(--border-weak-base)] bg-[var(--surface-base)] px-2.5 py-1 text-12-medium">
                          <code>{uid}</code>
                          <IconButton
                            icon={<Icon name="close" size="small" />}
                            size="small"
                            variant="ghost"
                            aria-label="移除用户"
                            onClick={() => void removeUser("feishu", uid)}
                          />
                        </div>
                      )}
                    </For>
                  </Show>
                </div>

                <Show when={feishuVisitors().length > 0}>
                  <div class="mt-4 border-t border-[var(--border-weak-base)] pt-3">
                    <div class="mb-2 text-12-medium text-[var(--text-weak)]">最近被拦截的飞书访客（点击一键授权）：</div>
                    <div class="flex flex-col gap-1.5">
                      <For each={feishuVisitors()}>
                        {(v) => (
                          <div class="flex items-center justify-between gap-2 rounded bg-[var(--surface-base)] px-2.5 py-1.5 text-12-regular">
                            <span class="truncate">
                              <code>{v.userId}</code> · {v.lastMessage}
                            </span>
                            <Button size="small" variant="outline" onClick={() => void addUser("feishu", v.userId)}>
                              允许接入
                            </Button>
                          </div>
                        )}
                      </For>
                    </div>
                  </div>
                </Show>
              </div>
            </SettingsList>
          </Tabs.Content>
        </Tabs>

        <div class="mt-5 rounded-lg border border-[var(--border-weak-base)] bg-[var(--surface-raised-base)] p-4 text-12-regular text-[var(--text-weak)]">
          <div class="mb-1.5 text-13-medium text-[var(--text-strong)]">远程控制指令速查（微信 / 飞书通用）</div>
          <div>
            <code>/projects</code> 列出项目 · <code>/project &lt;编号|名称&gt;</code> 切换项目 ·{" "}
            <code>/sessions</code> 列出会话 · <code>/new [标题]</code> 新建会话 ·{" "}
            <code>/session &lt;编号&gt;</code> 切换会话 · <code>/history</code> 查看历史 ·{" "}
            <code>/agent</code> / <code>/model</code> 切换智能体与模型 · <code>/stop</code> 中止任务 ·{" "}
            <code>/help</code> 查看完整指令
          </div>
        </div>
      </div>
    </div>
  )
}
