export * as FeishuChannel from "./feishu.js"

import * as Lark from "@larksuiteoapi/node-sdk"
import { ChannelConfig } from "./config.js"

export interface IncomingFeishuMessage {
  readonly userId: string
  readonly chatId: string
  readonly messageId: string
  readonly text: string
}

export interface FeishuCardAction {
  readonly userId: string
  readonly chatId: string
  readonly messageId: string
  readonly action: string
  readonly requestId: string
}

export class FeishuBridge {
  private client: Lark.Client | null = null
  private wsClient: Lark.WSClient | null = null
  private running = false
  private lastError: string | null = null
  private readonly seenMessageIds = new Set<string>()

  constructor(
    private readonly onMessage: (msg: IncomingFeishuMessage) => Promise<void>,
    private readonly onCardAction: (evt: FeishuCardAction) => Promise<void>,
  ) {}

  get status() {
    return {
      running: this.running,
      lastError: this.lastError,
    }
  }

  start(): void {
    if (this.running) return
    const cfg = ChannelConfig.read().feishu
    if (!cfg.enabled || !cfg.appId.trim() || !cfg.appSecret.trim()) return

    try {
      this.client = new Lark.Client({
        appId: cfg.appId.trim(),
        appSecret: cfg.appSecret.trim(),
        domain: Lark.Domain.Feishu,
      })

      this.wsClient = new Lark.WSClient({
        appId: cfg.appId.trim(),
        appSecret: cfg.appSecret.trim(),
        domain: Lark.Domain.Feishu,
        loggerLevel: Lark.LoggerLevel.warn,
      })

      const dispatcher = new Lark.EventDispatcher({}).register({
        "im.message.receive_v1": async (data) => {
          const message = data.message
          const sender = data.sender
          const messageId = message?.message_id
          const chatId = message?.chat_id
          const userId = sender?.sender_id?.open_id || sender?.sender_id?.user_id
          if (!messageId || !chatId || !userId) return

          if (this.seenMessageIds.has(messageId)) return
          this.seenMessageIds.add(messageId)
          if (this.seenMessageIds.size > 500) {
            const first = this.seenMessageIds.values().next().value
            if (first) this.seenMessageIds.delete(first)
          }

          const text = extractFeishuText(message.message_type, message.content)
          if (!text) return

          void this.onMessage({ userId, chatId, messageId, text })
        },
        "card.action.trigger": async (data: unknown) => {
          const raw = data as {
            operator?: { open_id?: string; user_id?: string }
            context?: { open_chat_id?: string; open_message_id?: string }
            action?: { value?: Record<string, string> }
          }
          const userId = raw.operator?.open_id || raw.operator?.user_id
          const chatId = raw.context?.open_chat_id
          const messageId = raw.context?.open_message_id
          const action = raw.action?.value?.action
          const requestId = raw.action?.value?.requestId
          if (userId && chatId && messageId && action && requestId) {
            void this.onCardAction({ userId, chatId, messageId, action, requestId })
          }
          return {}
        },
      })

      this.running = true
      this.lastError = null
      void this.wsClient.start({ eventDispatcher: dispatcher }).catch((error: unknown) => {
        this.lastError = error instanceof Error ? error.message : String(error)
        this.running = false
      })
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      this.running = false
    }
  }

  stop(): void {
    this.running = false
    if (this.wsClient) {
      try {
        this.wsClient.close({ force: true })
      } catch {}
      this.wsClient = null
    }
    this.client = null
  }

  async sendText(chatId: string, text: string): Promise<string | null> {
    if (!this.client) throw new Error("Feishu client is not running")
    const res = await this.client.im.v1.message.create({
      params: { receive_id_type: "chat_id" },
      data: {
        receive_id: chatId,
        msg_type: "text",
        content: JSON.stringify({ text }),
      },
    })
    return res.data?.message_id ?? null
  }

  async sendCard(
    chatId: string,
    title: string,
    markdown: string,
    permissionRequestId?: string,
  ): Promise<string | null> {
    if (!this.client) throw new Error("Feishu client is not running")
    const card = buildFeishuCard(title, markdown, permissionRequestId)
    const res = await this.client.im.v1.message.create({
      params: { receive_id_type: "chat_id" },
      data: {
        receive_id: chatId,
        msg_type: "interactive",
        content: JSON.stringify(card),
      },
    })
    return res.data?.message_id ?? null
  }

  async updateCard(
    messageId: string,
    title: string,
    markdown: string,
    permissionRequestId?: string,
  ): Promise<void> {
    if (!this.client) return
    const card = buildFeishuCard(title, markdown, permissionRequestId)
    await this.client.im.v1.message.patch({
      path: { message_id: messageId },
      data: {
        content: JSON.stringify(card),
      },
    })
  }
}

function buildFeishuCard(title: string, markdown: string, permissionRequestId?: string) {
  const elements: Record<string, unknown>[] = [
    {
      tag: "markdown",
      content: markdown.slice(0, 12000),
    },
  ]

  if (permissionRequestId) {
    elements.push({
      tag: "action",
      actions: [
        {
          tag: "button",
          text: { tag: "plain_text", content: "允许本次" },
          type: "primary",
          value: { action: "once", requestId: permissionRequestId },
        },
        {
          tag: "button",
          text: { tag: "plain_text", content: "始终允许" },
          type: "default",
          value: { action: "always", requestId: permissionRequestId },
        },
        {
          tag: "button",
          text: { tag: "plain_text", content: "拒绝" },
          type: "danger",
          value: { action: "reject", requestId: permissionRequestId },
        },
      ],
    })
  }

  return {
    config: { wide_screen_mode: true },
    header: {
      title: { tag: "plain_text", content: title },
      template: permissionRequestId ? "orange" : "blue",
    },
    elements,
  }
}

function extractFeishuText(messageType: string | undefined, content: string | undefined): string {
  if (!content) return ""
  try {
    const parsed = JSON.parse(content) as { text?: string; content?: Array<Array<{ tag?: string; text?: string }>> }
    if (messageType === "text" && typeof parsed.text === "string") {
      return parsed.text.replace(/@_user_\d+/g, "").trim()
    }
    if (messageType === "post" && Array.isArray(parsed.content)) {
      return parsed.content
        .flatMap((line) => line.map((node) => (node.tag === "text" && node.text ? node.text : "")))
        .join("")
        .replace(/@_user_\d+/g, "")
        .trim()
    }
  } catch {}
  return ""
}
