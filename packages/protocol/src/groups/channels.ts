import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { InvalidRequestError, ServiceUnavailableError } from "../errors.js"

export const ChannelPlatformSchema = Schema.Union([Schema.Literal("wechat"), Schema.Literal("feishu")])

export const WechatChannelConfigSchema = Schema.Struct({
  enabled: Schema.Boolean,
  allowlistOnly: Schema.Boolean,
  allowedUsers: Schema.Array(Schema.String),
  botToken: Schema.NullOr(Schema.String),
  botId: Schema.NullOr(Schema.String),
  baseUrl: Schema.String,
  updatesBuf: Schema.String,
  defaultProjectId: Schema.NullOr(Schema.String),
  autoPermission: Schema.Boolean,
})

export const FeishuChannelConfigSchema = Schema.Struct({
  enabled: Schema.Boolean,
  allowlistOnly: Schema.Boolean,
  allowedUsers: Schema.Array(Schema.String),
  appId: Schema.String,
  appSecret: Schema.String,
  defaultProjectId: Schema.NullOr(Schema.String),
  autoPermission: Schema.Boolean,
})

export const VisitorRecordSchema = Schema.Struct({
  platform: ChannelPlatformSchema,
  userId: Schema.String,
  lastMessage: Schema.String,
  timestamp: Schema.String,
})

export const BridgeStateSchema = Schema.Struct({
  running: Schema.Boolean,
  lastError: Schema.NullOr(Schema.String),
})

export const ChannelRuntimeStatusSchema = Schema.Struct({
  store: Schema.Struct({
    wechat: WechatChannelConfigSchema,
    feishu: FeishuChannelConfigSchema,
    recentVisitors: Schema.Array(VisitorRecordSchema),
  }),
  wechatStatus: BridgeStateSchema,
  feishuStatus: BridgeStateSchema,
})

export const UpdateWechatPayload = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  allowlistOnly: Schema.optional(Schema.Boolean),
  allowedUsers: Schema.optional(Schema.Array(Schema.String)),
  defaultProjectId: Schema.optional(Schema.NullOr(Schema.String)),
  autoPermission: Schema.optional(Schema.Boolean),
})

export const UpdateFeishuPayload = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  allowlistOnly: Schema.optional(Schema.Boolean),
  allowedUsers: Schema.optional(Schema.Array(Schema.String)),
  appId: Schema.optional(Schema.String),
  appSecret: Schema.optional(Schema.String),
  defaultProjectId: Schema.optional(Schema.NullOr(Schema.String)),
  autoPermission: Schema.optional(Schema.Boolean),
})

export const AllowedUserPayload = Schema.Struct({
  platform: ChannelPlatformSchema,
  userId: Schema.String,
})

export const WechatQrLoginStartSchema = Schema.Struct({
  qrcode: Schema.String,
  qrDataUrl: Schema.String,
  qrContent: Schema.String,
})

export const WechatQrPollPayload = Schema.Struct({
  qrcode: Schema.String,
})

export const WechatQrPollResultSchema = Schema.Struct({
  status: Schema.Union([
    Schema.Literal("waiting"),
    Schema.Literal("scanned"),
    Schema.Literal("confirmed"),
    Schema.Literal("expired"),
  ]),
  botToken: Schema.optional(Schema.String),
  botId: Schema.optional(Schema.String),
  userId: Schema.optional(Schema.String),
  baseUrl: Schema.optional(Schema.String),
})

export const ChannelsGroup = HttpApiGroup.make("server.channels")
  .add(
    HttpApiEndpoint.get("channels.status", "/api/experimental/channels/status", {
      success: ChannelRuntimeStatusSchema,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.channels.status",
        summary: "Get WeChat and Feishu remote control status",
        description: "Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("channels.updateWechat", "/api/experimental/channels/wechat", {
      payload: UpdateWechatPayload,
      success: ChannelRuntimeStatusSchema,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.channels.updateWechat",
        summary: "Update WeChat remote control settings",
        description: "Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("channels.updateFeishu", "/api/experimental/channels/feishu", {
      payload: UpdateFeishuPayload,
      success: ChannelRuntimeStatusSchema,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.channels.updateFeishu",
        summary: "Update Feishu remote control settings",
        description: "Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("channels.addUser", "/api/experimental/channels/users/add", {
      payload: AllowedUserPayload,
      success: ChannelRuntimeStatusSchema,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.channels.addUser",
        summary: "Add an allowed user to WeChat or Feishu allowlist",
        description: "Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("channels.removeUser", "/api/experimental/channels/users/remove", {
      payload: AllowedUserPayload,
      success: ChannelRuntimeStatusSchema,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.channels.removeUser",
        summary: "Remove an allowed user from WeChat or Feishu allowlist",
        description: "Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("channels.wechatQrStart", "/api/experimental/channels/wechat/qr-start", {
      success: WechatQrLoginStartSchema,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.channels.wechatQrStart",
        summary: "Start WeChat iLink QR code login",
        description: "Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("channels.wechatQrPoll", "/api/experimental/channels/wechat/qr-poll", {
      payload: WechatQrPollPayload,
      success: WechatQrPollResultSchema,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.channels.wechatQrPoll",
        summary: "Poll WeChat iLink QR code login status",
        description: "Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("channels.wechatLogout", "/api/experimental/channels/wechat/logout", {
      success: ChannelRuntimeStatusSchema,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.channels.wechatLogout",
        summary: "Logout WeChat iLink bot",
        description: "Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "channels",
      description: "Experimental WeChat and Feishu remote control channel routes.",
    }),
  )
