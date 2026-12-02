import { describe, expect, test } from "bun:test"
import { allocateFreePort, parseSubscriptionContent, sortNodesByDelay } from "../../src/network/subscription-proxy.js"

describe("SubscriptionProxy", () => {
  test("parses Clash YAML proxies", () => {
    const yaml = `
proxies:
  - name: "HK-01"
    type: ss
    server: 1.2.3.4
    port: 8388
    cipher: aes-256-gcm
    password: secret
  - name: "JP-01"
    type: trojan
    server: jp.example.com
    port: 443
    password: pass
`
    const nodes = parseSubscriptionContent(yaml)
    expect(nodes.length).toBe(2)
    expect(nodes[0]?.name).toBe("HK-01")
    expect(nodes[0]?.type).toBe("ss")
    expect(nodes[1]?.name).toBe("JP-01")
    expect(nodes[1]?.port).toBe(443)
  })

  test("parses base64 URI subscription links", () => {
    const raw = [
      "socks5://user:pass@10.0.0.1:1080#SocksNode",
      "trojan://secret@example.com:443?sni=example.com#TrojanNode",
    ].join("\n")
    const encoded = Buffer.from(raw, "utf8").toString("base64")
    const nodes = parseSubscriptionContent(encoded)
    expect(nodes.length).toBe(2)
    expect(nodes[0]?.name).toBe("SocksNode")
    expect(nodes[0]?.type).toBe("socks5")
    expect(nodes[1]?.name).toBe("TrojanNode")
    expect(nodes[1]?.type).toBe("trojan")
  })

  test("sorts nodes by delay ascending with -1 at the end", () => {
    const sorted = sortNodesByDelay([
      { name: "Failed", type: "ss", server: "a", port: 1, delay: -1, raw: {} },
      { name: "Slow", type: "ss", server: "b", port: 2, delay: 300, raw: {} },
      { name: "Untested", type: "ss", server: "c", port: 3, delay: null, raw: {} },
      { name: "Fast", type: "ss", server: "d", port: 4, delay: 45, raw: {} },
    ])
    expect(sorted.map((n) => n.name)).toEqual(["Fast", "Slow", "Untested", "Failed"])
  })

  test("allocates uncommon free port avoiding excluded set", async () => {
    const excluded = new Set<number>([7890, 1080, 8080])
    const port1 = await allocateFreePort(excluded)
    excluded.add(port1)
    const port2 = await allocateFreePort(excluded)
    expect(port1).toBeGreaterThanOrEqual(1024)
    expect(port2).not.toBe(port1)
  })
})
