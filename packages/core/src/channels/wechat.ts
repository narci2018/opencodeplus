export * as WechatChannel from "./wechat.js"

import crypto from "node:crypto"
import QRCode from "qrcode"
import { ChannelConfig } from "./config.js"

export interface WechatQrLoginStart {
  readonly qrcode: string
  readonly qrDataUrl: string
  readonly qrContent: string
}

export interface WechatQrPollResult {
  readonly status: "waiting" | "scanned" | "confirmed" | "expired"
  readonly botToken?: string
  readonly botId?: string
  readonly userId?: string
  readonly baseUrl?: string
}

export interface IncomingWechatMessage {
  readonly userId: string
  readonly text: string
  readonly contextToken: string
}

function randomWechatUin(): string {
  const num = crypto.randomBytes(4).readUInt32BE(0)
  return Buffer.from(String(num), "utf8").toString("base64")
}

function buildHeaders(token?: string | null): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "X-WECHAT-UIN": randomWechatUin(),
    ...(token
      ? {
          AuthorizationType: "ilink_bot_token",
          Authorization: `Bearer ${token}`,
        }
      : {}),
  }
}

export async function startQrLogin(baseUrl = "https://ilinkai.weixin.qq.com"): Promise<WechatQrLoginStart> {
  const cleanBase = baseUrl.replace(/\/$/, "")
  const res = await fetch(`${cleanBase}/ilink/bot/get_bot_qrcode?bot_type=3`, {
    method: "GET",
    headers: buildHeaders(),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`Failed to get WeChat QR code: HTTP ${res.status}`)
  const data = (await res.json()) as {
    qrcode?: string
    qrcode_img_content?: string
    errcode?: number
    errmsg?: string
  }
  if (!data.qrcode || !data.qrcode_img_content) {
    throw new Error(data.errmsg || "Invalid QR code response from WeChat iLink")
  }
  const qrDataUrl = await QRCode.toDataURL(data.qrcode_img_content, {
    width: 240,
    margin: 2,
  })
  return {
    qrcode: data.qrcode,
    qrDataUrl,
    qrContent: data.qrcode_img_content,
  }
}

export async function pollQrStatus(
  qrcode: string,
  baseUrl = "https://ilinkai.weixin.qq.com",
): Promise<WechatQrPollResult> {
  const cleanBase = baseUrl.replace(/\/$/, "")
  const res = await fetch(`${cleanBase}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`, {
    method: "GET",
    headers: {
      ...buildHeaders(),
      "iLink-App-ClientVersion": "1",
    },
    signal: AbortSignal.timeout(40_000),
  })
  if (!res.ok) throw new Error(`QR status check failed: HTTP ${res.status}`)
  const data = (await res.json()) as {
    status?: string
    bot_token?: string
    ilink_bot_id?: string
    ilink_user_id?: string
    baseurl?: string
  }
  const raw = (data.status ?? "wait").toLowerCase()
  if (raw === "confirmed") {
    return {
      status: "confirmed",
      botToken: data.bot_token,
      botId: data.ilink_bot_id,
      userId: data.ilink_user_id,
      baseUrl: data.baseurl || cleanBase,
    }
  }
  if (raw === "scaned" || raw === "scanned") return { status: "scanned" }
  if (raw === "expired") return { status: "expired" }
  return { status: "waiting" }
}

interface RawUpdateMessage {
  readonly from_user_id?: string
  readonly message_type?: number
  readonly context_token?: string
  readonly item_list?: ReadonlyArray<{
    readonly type?: number
    readonly text_item?: { readonly text?: string }
  }>
}

export class WechatBridge {
  private abort: AbortController | null = null
  private readonly contextTokens = new Map<string, string>()
  private running = false
  private lastError: string | null = null

  constructor(private readonly onMessage: (msg: IncomingWechatMessage) => Promise<void>) {}

  get status() {
    return {
      running: this.running,
      lastError: this.lastError,
    }
  }

  start(): void {
    if (this.running) return
    const cfg = ChannelConfig.read().wechat
    if (!cfg.enabled || !cfg.botToken) return
    this.abort = new AbortController()
    this.running = true
    this.lastError = null
    void this.pollLoop(this.abort.signal)
  }

  stop(): void {
    this.running = false
    if (this.abort) {
      this.abort.abort()
      this.abort = null
    }
  }

  private async pollLoop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted && this.running) {
      const cfg = ChannelConfig.read().wechat
      if (!cfg.enabled || !cfg.botToken) {
        this.running = false
        return
      }
      const cleanBase = (cfg.baseUrl || "https://ilinkai.weixin.qq.com").replace(/\/$/, "")
      try {
        const res = await fetch(`${cleanBase}/ilink/bot/getupdates`, {
          method: "POST",
          headers: buildHeaders(cfg.botToken),
          body: JSON.stringify({
            get_updates_buf: cfg.updatesBuf || "",
            base_info: { channel_version: "1.0.0" },
          }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(40_000)]),
        })
        if (!res.ok) {
          throw new Error(`WeChat getupdates HTTP ${res.status}`)
        }
        const data = (await res.json()) as {
          ret?: number
          errcode?: number
          errmsg?: string
          get_updates_buf?: string
          msgs?: RawUpdateMessage[]
        }
        if (data.errcode === -14) {
          this.lastError = "WeChat session expired, please scan QR code again"
          this.running = false
          return
        }
        if (typeof data.get_updates_buf === "string" && data.get_updates_buf !== cfg.updatesBuf) {
          const latest = ChannelConfig.read()
          ChannelConfig.write({
            ...latest,
            wechat: { ...latest.wechat, updatesBuf: data.get_updates_buf },
          })
        }
        this.lastError = null
        if (Array.isArray(data.msgs)) {
          for (const msg of data.msgs) {
            if (msg.message_type !== 1 || !msg.from_user_id) continue
            if (msg.context_token) {
              this.contextTokens.set(msg.from_user_id, msg.context_token)
            }
            const text = (msg.item_list ?? [])
              .filter((item) => item.type === 1 && item.text_item?.text)
              .map((item) => item.text_item!.text!.trim())
              .join("\n")
              .trim()
            if (!text) continue
            void this.onMessage({
              userId: msg.from_user_id,
              text,
              contextToken: msg.context_token ?? this.contextTokens.get(msg.from_user_id) ?? "",
            })
          }
        }
      } catch (error) {
        if (signal.aborted) return
        this.lastError = error instanceof Error ? error.message : String(error)
        await new Promise((r) => setTimeout(r, 3_000))
      }
    }
  }

  async sendText(userId: string, text: string, explicitContextToken?: string): Promise<void> {
    const cfg = ChannelConfig.read().wechat
    if (!cfg.botToken) throw new Error("WeChat bot is not logged in")
    const contextToken = explicitContextToken ?? this.contextTokens.get(userId) ?? ""
    const cleanBase = (cfg.baseUrl || "https://ilinkai.weixin.qq.com").replace(/\/$/, "")

    const chunks = splitChunks(text, 3500)
    for (const chunk of chunks) {
      const clientId = `oc_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`
      const res = await fetch(`${cleanBase}/ilink/bot/sendmessage`, {
        method: "POST",
        headers: buildHeaders(cfg.botToken),
        body: JSON.stringify({
          msg: {
            from_user_id: "",
            to_user_id: userId,
            client_id: clientId,
            message_type: 2,
            message_state: 2,
            context_token: contextToken,
            item_list: [{ type: 1, text_item: { text: chunk } }],
          },
          base_info: { channel_version: "1.0.0" },
        }),
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) {
        throw new Error(`WeChat sendmessage HTTP ${res.status}`)
      }
    }
  }
}

function splitChunks(text: string, maxLen: number): string[] {
  if (text.length <= maxLen) return [text]
  const chunks: string[] = []
  let rest = text
  while (rest.length > 0) {
    if (rest.length <= maxLen) {
      chunks.push(rest)
      break
    }
    let cut = rest.lastIndexOf("\n", maxLen)
    if (cut < maxLen * 0.5) cut = maxLen
    chunks.push(rest.slice(0, cut))
    rest = rest.slice(cut).trimStart()
  }
  return chunks
}
