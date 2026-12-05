import { ChannelManager } from "@opencode/core/channels/manager"
import { InvalidRequestError } from "@opencode/protocol/errors"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"

function toPublicStatus(status: ChannelManager.ChannelRuntimeStatus) {
  return {
    store: {
      wechat: {
        ...status.store.wechat,
        allowedUsers: [...status.store.wechat.allowedUsers],
      },
      feishu: {
        ...status.store.feishu,
        allowedUsers: [...status.store.feishu.allowedUsers],
      },
      recentVisitors: [...status.store.recentVisitors],
    },
    wechatStatus: status.wechatStatus,
    feishuStatus: status.feishuStatus,
  }
}

export const ChannelsHandler = HttpApiBuilder.group(Api, "server.channels", (handlers) =>
  Effect.gen(function* () {
    const manager = yield* ChannelManager.Service
    yield* manager.boot

    return handlers
      .handle("channels.status", () => manager.getStatus.pipe(Effect.map(toPublicStatus)))
      .handle("channels.updateWechat", (req) =>
        manager.updateWechatConfig(req.payload).pipe(Effect.map(toPublicStatus)),
      )
      .handle("channels.updateFeishu", (req) =>
        manager.updateFeishuConfig(req.payload).pipe(Effect.map(toPublicStatus)),
      )
      .handle("channels.addUser", (req) =>
        manager.addAllowedUser(req.payload.platform, req.payload.userId).pipe(Effect.map(toPublicStatus)),
      )
      .handle("channels.removeUser", (req) =>
        manager.removeAllowedUser(req.payload.platform, req.payload.userId).pipe(Effect.map(toPublicStatus)),
      )
      .handle("channels.wechatQrStart", () =>
        manager.startWechatQrLogin().pipe(
          Effect.mapError((cause) => new InvalidRequestError({ message: cause.message })),
        ),
      )
      .handle("channels.wechatQrPoll", (req) =>
        manager.pollWechatQrStatus(req.payload.qrcode).pipe(
          Effect.mapError((cause) => new InvalidRequestError({ message: cause.message })),
        ),
      )
      .handle("channels.wechatLogout", () => manager.logoutWechat().pipe(Effect.map(toPublicStatus)))
  }),
)
