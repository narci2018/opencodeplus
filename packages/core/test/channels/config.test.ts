import { describe, expect, test } from "bun:test"
import { ChannelConfig } from "../../src/channels/config.js"

describe("ChannelConfig", () => {
  test("default store enables allowlistOnly for both platforms", () => {
    const store = ChannelConfig.defaultStore()
    expect(store.wechat.allowlistOnly).toBe(true)
    expect(store.feishu.allowlistOnly).toBe(true)
    expect(store.wechat.allowedUsers).toEqual([])
    expect(store.feishu.allowedUsers).toEqual([])
  })

  test("user routes isolate per platform and userId", () => {
    ChannelConfig.setUserRoute("wechat", "wx_u1", { projectId: "prj_1", sessionId: "ses_1" })
    ChannelConfig.setUserRoute("feishu", "ou_u2", { projectId: "prj_2", sessionId: "ses_2" })
    expect(ChannelConfig.getUserRoute("wechat", "wx_u1")).toEqual({ projectId: "prj_1", sessionId: "ses_1" })
    expect(ChannelConfig.getUserRoute("feishu", "ou_u2")).toEqual({ projectId: "prj_2", sessionId: "ses_2" })
  })
})
