export * as ChannelConfig from "./config.js"

import fs from "node:fs"
import path from "node:path"
import { Global } from "@opencode/util/global"

export type ChannelPlatform = "wechat" | "feishu"

export interface WechatChannelConfig {
  readonly enabled: boolean
  readonly allowlistOnly: boolean
  readonly allowedUsers: readonly string[]
  readonly botToken: string | null
  readonly botId: string | null
  readonly baseUrl: string
  readonly updatesBuf: string
  readonly defaultProjectId: string | null
  readonly autoPermission: boolean
}

export interface FeishuChannelConfig {
  readonly enabled: boolean
  readonly allowlistOnly: boolean
  readonly allowedUsers: readonly string[]
  readonly appId: string
  readonly appSecret: string
  readonly defaultProjectId: string | null
  readonly autoPermission: boolean
}

export interface UserRouteState {
  readonly projectId?: string
  readonly sessionId?: string
  readonly agent?: string
  readonly model?: string
  readonly autoPermission?: boolean
}

export interface VisitorRecord {
  readonly platform: ChannelPlatform
  readonly userId: string
  readonly lastMessage: string
  readonly timestamp: string
}

export interface ChannelsStore {
  readonly wechat: WechatChannelConfig
  readonly feishu: FeishuChannelConfig
  readonly userRoutes: Record<string, UserRouteState>
  readonly recentVisitors: readonly VisitorRecord[]
}

const CONFIG_PATH = () => path.join(Global.Path.config, "channels.json")

export function defaultStore(): ChannelsStore {
  return {
    wechat: {
      enabled: false,
      allowlistOnly: true,
      allowedUsers: [],
      botToken: null,
      botId: null,
      baseUrl: "https://ilinkai.weixin.qq.com",
      updatesBuf: "",
      defaultProjectId: null,
      autoPermission: false,
    },
    feishu: {
      enabled: false,
      allowlistOnly: true,
      allowedUsers: [],
      appId: "",
      appSecret: "",
      defaultProjectId: null,
      autoPermission: false,
    },
    userRoutes: {},
    recentVisitors: [],
  }
}

export function read(): ChannelsStore {
  const fallback = defaultStore()
  try {
    const raw = fs.readFileSync(CONFIG_PATH(), "utf8")
    const parsed = JSON.parse(raw) as Partial<ChannelsStore>
    return {
      wechat: { ...fallback.wechat, ...(parsed.wechat ?? {}) },
      feishu: { ...fallback.feishu, ...(parsed.feishu ?? {}) },
      userRoutes: parsed.userRoutes && typeof parsed.userRoutes === "object" ? parsed.userRoutes : {},
      recentVisitors: Array.isArray(parsed.recentVisitors) ? parsed.recentVisitors.slice(0, 20) : [],
    }
  } catch {
    return fallback
  }
}

export function write(store: ChannelsStore): void {
  fs.mkdirSync(path.dirname(CONFIG_PATH()), { recursive: true })
  fs.writeFileSync(CONFIG_PATH(), JSON.stringify(store, null, 2), "utf8")
}

export function isUserAllowed(platform: ChannelPlatform, userId: string): boolean {
  const store = read()
  const cfg = store[platform]
  if (!cfg.allowlistOnly) return true
  return cfg.allowedUsers.includes(userId)
}

export function recordVisitor(platform: ChannelPlatform, userId: string, lastMessage: string): void {
  const store = read()
  const filtered = store.recentVisitors.filter((v) => !(v.platform === platform && v.userId === userId))
  const next: VisitorRecord = {
    platform,
    userId,
    lastMessage: lastMessage.slice(0, 120),
    timestamp: new Date().toISOString(),
  }
  write({
    ...store,
    recentVisitors: [next, ...filtered].slice(0, 20),
  })
}

export function getUserRoute(platform: ChannelPlatform, userId: string): UserRouteState {
  const store = read()
  return store.userRoutes[`${platform}:${userId}`] ?? {}
}

export function setUserRoute(platform: ChannelPlatform, userId: string, patch: Partial<UserRouteState>): UserRouteState {
  const store = read()
  const key = `${platform}:${userId}`
  const next = { ...(store.userRoutes[key] ?? {}), ...patch }
  write({
    ...store,
    userRoutes: { ...store.userRoutes, [key]: next },
  })
  return next
}
