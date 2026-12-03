export * as SubscriptionProxy from "./subscription-proxy.js"

import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import zlib from "node:zlib"
import { Global } from "@opencode/util/global"

export interface ProxyNode {
  readonly name: string
  readonly type: string
  readonly server: string
  readonly port: number
  readonly delay: number | null
  readonly raw: Record<string, unknown>
}

export interface Subscription {
  readonly id: string
  readonly name: string
  readonly url: string
  readonly updatedAt?: string
  readonly nodes: readonly ProxyNode[]
}

export type ProxyMode = "direct" | "simple" | "subscription"

export interface ProxyConfigState {
  readonly mode: ProxyMode
  readonly simpleProxy: string | null
  readonly activeSubscriptionId: string | null
  readonly activeNodeName: string | null
  readonly subscriptions: readonly Subscription[]
}

export interface ProxyRuntimeStatus extends ProxyConfigState {
  readonly runningPort: number | null
  readonly controllerPort: number | null
  readonly kernelReady: boolean
}

const RESERVED_PORTS = new Set([
  1080, 1081, 3306, 5432, 6379, 7890, 7891, 7892, 7893, 8080, 8081, 8888, 9090, 10808, 10809, 20808, 20809,
])

const CONFIG_FILE = () => path.join(Global.Path.config, "proxy-subscriptions.json")
const RUNTIME_DIR = () => path.join(Global.Path.state, "mihomo")
const RUNTIME_CONFIG = () => path.join(RUNTIME_DIR(), "config.yaml")

let child: ChildProcess | null = null
let activeMixedPort: number | null = null
let activeControllerPort: number | null = null
let activeSignature: string | null = null
let lifecycleLock: Promise<void> = Promise.resolve()

function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = lifecycleLock.then(fn, fn)
  lifecycleLock = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

function defaultState(): ProxyConfigState {
  const envProxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
  return {
    mode: envProxy?.trim() ? "simple" : "direct",
    simpleProxy: envProxy?.trim() || null,
    activeSubscriptionId: null,
    activeNodeName: null,
    subscriptions: [],
  }
}

export function readState(): ProxyConfigState {
  try {
    const raw = fs.readFileSync(CONFIG_FILE(), "utf8")
    const parsed = JSON.parse(raw) as Partial<ProxyConfigState>
    const mode: ProxyMode =
      parsed.mode === "subscription" ? "subscription" : parsed.mode === "simple" ? "simple" : "direct"
    return {
      mode,
      simpleProxy: typeof parsed.simpleProxy === "string" && parsed.simpleProxy.trim() ? parsed.simpleProxy.trim() : null,
      activeSubscriptionId: typeof parsed.activeSubscriptionId === "string" ? parsed.activeSubscriptionId : null,
      activeNodeName: typeof parsed.activeNodeName === "string" ? parsed.activeNodeName : null,
      subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
    }
  } catch {
    return defaultState()
  }
}

export function writeState(state: ProxyConfigState): void {
  fs.mkdirSync(path.dirname(CONFIG_FILE()), { recursive: true })
  fs.writeFileSync(CONFIG_FILE(), JSON.stringify(state, null, 2), "utf8")
}

export function sortNodesByDelay(nodes: readonly ProxyNode[]): ProxyNode[] {
  return [...nodes].sort((a, b) => {
    const aValid = a.delay !== null && a.delay > 0
    const bValid = b.delay !== null && b.delay > 0
    if (aValid && bValid) return (a.delay as number) - (b.delay as number)
    if (aValid) return -1
    if (bValid) return 1
    if (a.delay === null && b.delay === -1) return -1
    if (a.delay === -1 && b.delay === null) return 1
    return a.name.localeCompare(b.name)
  })
}

export function getStatus(): ProxyRuntimeStatus {
  const state = readState()
  return {
    ...state,
    runningPort: activeMixedPort,
    controllerPort: activeControllerPort,
    kernelReady: child !== null && activeControllerPort !== null,
  }
}

function loopbackNoProxy(): string {
  return [
    ...new Set(
      [process.env.NO_PROXY, process.env.no_proxy, "127.0.0.1,localhost,::1"].flatMap((value) =>
        (value ?? "").split(",").flatMap((entry) => entry.trim() || []),
      ),
    ),
  ].join(",")
}

function setProcessProxy(url: string | null): void {
  const keys = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"]
  for (const key of keys) {
    if (!url) delete process.env[key]
    else process.env[key] = url
  }
  const noProxy = loopbackNoProxy()
  process.env.NO_PROXY = noProxy
  process.env.no_proxy = noProxy
}

async function isPortFree(port: number): Promise<boolean> {
  if (RESERVED_PORTS.has(port)) return false
  return new Promise((resolve) => {
    const server = net.createServer()
    server.unref()
    server.once("error", () => resolve(false))
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(true))
    })
  })
}

async function allocateEphemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : 0
      server.close(() => {
        if (port > 0) resolve(port)
        else reject(new Error("Failed to allocate ephemeral port"))
      })
    })
  })
}

export async function allocateFreePort(exclude: ReadonlySet<number>): Promise<number> {
  const min = 32768
  const max = 60999
  for (let i = 0; i < 25; i++) {
    const candidate = min + Math.floor(Math.random() * (max - min + 1))
    if (exclude.has(candidate)) continue
    if (await isPortFree(candidate)) return candidate
  }
  for (let i = 0; i < 10; i++) {
    const port = await allocateEphemeralPort()
    if (!exclude.has(port) && !RESERVED_PORTS.has(port)) return port
  }
  return allocateEphemeralPort()
}

function mihomoBinaryName(): string {
  return process.platform === "win32" ? "mihomo.exe" : "mihomo"
}

function findExistingMihomo(): string | null {
  const resourcesPath =
    "resourcesPath" in process && typeof process.resourcesPath === "string" ? process.resourcesPath : undefined
  const candidates = [
    process.env.OPENCODE_MIHOMO_PATH,
    resourcesPath ? path.join(resourcesPath, mihomoBinaryName()) : undefined,
    path.join(Global.Path.bin, mihomoBinaryName()),
  ].filter((item): item is string => Boolean(item))

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }

  const onPath = Bun.which("mihomo") ?? Bun.which("clash")
  return onPath ?? null
}

function mihomoAssetName(version: string): { filename: string; archive: "zip" | "gz" } {
  const archMap: Record<string, string> = {
    x64: "amd64",
    arm64: "arm64",
    ia32: "386",
  }
  const arch = archMap[process.arch] ?? "amd64"
  if (process.platform === "win32") {
    return { filename: `mihomo-windows-${arch}-${version}.zip`, archive: "zip" }
  }
  if (process.platform === "darwin") {
    return { filename: `mihomo-darwin-${arch}-${version}.gz`, archive: "gz" }
  }
  return { filename: `mihomo-linux-${arch}-${version}.gz`, archive: "gz" }
}

async function fetchLatestMihomoVersion(): Promise<string> {
  try {
    const res = await fetch("https://api.github.com/repos/MetaCubeX/mihomo/releases/latest", {
      headers: { "User-Agent": "opencode-plus" },
      signal: AbortSignal.timeout(8_000),
    })
    if (res.ok) {
      const data = (await res.json()) as { tag_name?: string }
      if (data.tag_name) return data.tag_name
    }
  } catch {}
  return "v1.19.1"
}

async function ensureMihomoBinary(): Promise<string> {
  const existing = findExistingMihomo()
  if (existing) return existing

  const version = await fetchLatestMihomoVersion()
  const asset = mihomoAssetName(version)
  const targetDir = Global.Path.bin
  fs.mkdirSync(targetDir, { recursive: true })
  const destExe = path.join(targetDir, mihomoBinaryName())
  const archivePath = path.join(targetDir, asset.filename)

  const urls = [
    `https://github.com/MetaCubeX/mihomo/releases/download/${version}/${asset.filename}`,
    `https://ghfast.top/https://github.com/MetaCubeX/mihomo/releases/download/${version}/${asset.filename}`,
  ]

  let downloaded = false
  let lastErr: unknown
  for (const url of urls) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(45_000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const buf = new Uint8Array(await res.arrayBuffer())
      fs.writeFileSync(archivePath, buf)
      downloaded = true
      break
    } catch (error) {
      lastErr = error
    }
  }

  if (!downloaded) {
    throw new Error(`Failed to download mihomo binary: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`)
  }

  try {
    if (asset.archive === "gz") {
      const compressed = fs.readFileSync(archivePath)
      const decompressed = zlib.gunzipSync(compressed)
      fs.writeFileSync(destExe, decompressed)
    } else {
      const extractDir = path.join(targetDir, "mihomo-extract")
      fs.rmSync(extractDir, { recursive: true, force: true })
      fs.mkdirSync(extractDir, { recursive: true })
      const proc = Bun.spawnSync(["tar", "-xf", archivePath, "-C", extractDir])
      if (proc.exitCode !== 0) {
        Bun.spawnSync([
          "powershell",
          "-NoProfile",
          "-Command",
          `Expand-Archive -Path '${archivePath}' -DestinationPath '${extractDir}' -Force`,
        ])
      }
      const files = fs.readdirSync(extractDir)
      const exe = files.find((f) => f.endsWith(".exe")) ?? files[0]
      if (!exe) throw new Error("No executable found inside mihomo archive")
      fs.copyFileSync(path.join(extractDir, exe), destExe)
      fs.rmSync(extractDir, { recursive: true, force: true })
    }
    if (process.platform !== "win32") {
      fs.chmodSync(destExe, 0o755)
    }
  } finally {
    fs.rmSync(archivePath, { force: true })
  }

  return destExe
}

function stopMihomo(): void {
  const proc = child
  child = null
  activeMixedPort = null
  activeControllerPort = null
  activeSignature = null
  if (!proc) return

  proc.stdout?.removeAllListeners()
  proc.stderr?.removeAllListeners()
  proc.removeAllListeners()
  try {
    proc.kill("SIGTERM")
  } catch {}
  const timer = setTimeout(() => {
    try {
      if (proc.exitCode === null) proc.kill("SIGKILL")
    } catch {}
  }, 500)
  timer.unref()
}

let exitHookRegistered = false
function registerExitHook(): void {
  if (exitHookRegistered) return
  exitHookRegistered = true
  process.once("exit", stopMihomo)
}

function buildMihomoConfigYaml(mixedPort: number, controllerPort: number, proxies: readonly ProxyNode[]): string {
  const rawProxies = proxies.map((p) => p.raw)
  const names = proxies.map((p) => p.name)
  const configObj = {
    "mixed-port": mixedPort,
    "bind-address": "127.0.0.1",
    "allow-lan": false,
    mode: "rule",
    "log-level": "warning",
    "external-controller": `127.0.0.1:${controllerPort}`,
    proxies: rawProxies,
    "proxy-groups": [
      {
        name: "PROXY",
        type: "select",
        proxies: names,
      },
    ],
    rules: ["MATCH,PROXY"],
  }
  return JSON.stringify(configObj, null, 2)
}

async function waitForController(controllerPort: number, proc: ChildProcess, logs: () => string): Promise<void> {
  const deadline = Date.now() + 6_000
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`mihomo exited early (${proc.exitCode}): ${logs()}`)
    }
    try {
      const res = await fetch(`http://127.0.0.1:${controllerPort}/version`, {
        signal: AbortSignal.timeout(500),
      })
      if (res.ok) return
    } catch {}
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`mihomo controller did not become ready on port ${controllerPort}: ${logs()}`)
}

async function startMihomo(proxies: readonly ProxyNode[], signature: string): Promise<void> {
  if (proxies.length === 0) throw new Error("No proxy nodes available to start kernel")
  if (child && activeSignature === signature && activeMixedPort && activeControllerPort) {
    return
  }

  stopMihomo()
  registerExitHook()
  const bin = await ensureMihomoBinary()
  fs.mkdirSync(RUNTIME_DIR(), { recursive: true })

  const excluded = new Set<number>(RESERVED_PORTS)
  let lastError: unknown

  for (let attempt = 0; attempt < 5; attempt++) {
    const mixedPort = await allocateFreePort(excluded)
    excluded.add(mixedPort)
    const controllerPort = await allocateFreePort(excluded)
    excluded.add(controllerPort)

    const yamlText = buildMihomoConfigYaml(mixedPort, controllerPort, proxies)
    fs.writeFileSync(RUNTIME_CONFIG(), yamlText, "utf8")

    let output = ""
    const proc = spawn(bin, ["-d", RUNTIME_DIR(), "-f", RUNTIME_CONFIG()], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })

    const appendOutput = (chunk: Buffer) => {
      output += chunk.toString()
      if (output.length > 8192) output = output.slice(-4096)
    }
    proc.stdout?.on("data", appendOutput)
    proc.stderr?.on("data", appendOutput)

    try {
      await waitForController(controllerPort, proc, () => output.slice(-500))
      proc.stdout?.removeAllListeners("data")
      proc.stderr?.removeAllListeners("data")
      proc.stdout?.resume()
      proc.stderr?.resume()
      child = proc
      activeMixedPort = mixedPort
      activeControllerPort = controllerPort
      activeSignature = signature
      proc.once("exit", () => {
        if (child === proc) {
          child = null
          activeMixedPort = null
          activeControllerPort = null
          activeSignature = null
        }
      })
      return
    } catch (error) {
      lastError = error
      proc.stdout?.removeAllListeners()
      proc.stderr?.removeAllListeners()
      proc.removeAllListeners()
      try {
        proc.kill("SIGTERM")
      } catch {}
      // Conflict or startup failure: loop allocates brand-new uncommon ports and retries
    }
  }

  throw new Error(`Failed to start mihomo after port conflict retries: ${lastError instanceof Error ? lastError.message : String(lastError)}`)
}

async function selectMihomoNode(nodeName: string): Promise<void> {
  if (!activeControllerPort) throw new Error("Mihomo controller is not running")
  const res = await fetch(`http://127.0.0.1:${activeControllerPort}/proxies/PROXY`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: nodeName }),
    signal: AbortSignal.timeout(3_000),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => "")
    throw new Error(`Failed to switch node "${nodeName}": HTTP ${res.status} ${text}`)
  }
}

export async function applyCurrentConfig(): Promise<ProxyRuntimeStatus> {
  return withLock(async () => {
    const state = readState()

    if (state.mode === "direct") {
      stopMihomo()
      setProcessProxy(null)
      return getStatus()
    }

    if (state.mode === "simple") {
      if (!state.simpleProxy) {
        stopMihomo()
        setProcessProxy(null)
        return getStatus()
      }

      const parsed = new URL(state.simpleProxy)
      if (parsed.protocol === "socks5:" || parsed.protocol === "socks:") {
        const node: ProxyNode = {
          name: "simple-socks",
          type: "socks5",
          server: parsed.hostname,
          port: Number(parsed.port || 1080),
          delay: null,
          raw: {
            name: "simple-socks",
            type: "socks5",
            server: parsed.hostname,
            port: Number(parsed.port || 1080),
            ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
            ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
          },
        }
        await startMihomo([node], `simple:${state.simpleProxy}`)
        await selectMihomoNode("simple-socks")
        setProcessProxy(`http://127.0.0.1:${activeMixedPort}`)
        return getStatus()
      }

      stopMihomo()
      setProcessProxy(state.simpleProxy)
      return getStatus()
    }

    const sub = state.subscriptions.find((s) => s.id === state.activeSubscriptionId) ?? state.subscriptions[0]
    if (!sub || sub.nodes.length === 0) {
      stopMihomo()
      setProcessProxy(null)
      return getStatus()
    }

    const targetNode =
      sub.nodes.find((n) => n.name === state.activeNodeName) ??
      sub.nodes.find((n) => n.delay !== -1) ??
      sub.nodes[0]!

    await startMihomo(sub.nodes, `sub:${sub.id}:${sub.updatedAt ?? ""}:${sub.nodes.length}`)
    await selectMihomoNode(targetNode.name)
    setProcessProxy(`http://127.0.0.1:${activeMixedPort}`)

    if (state.activeSubscriptionId !== sub.id || state.activeNodeName !== targetNode.name) {
      writeState({
        ...state,
        activeSubscriptionId: sub.id,
        activeNodeName: targetNode.name,
      })
    }

    return getStatus()
  })
}

export async function updateMode(input: {
  readonly mode: ProxyMode
  readonly simpleProxy?: string | null
  readonly activeSubscriptionId?: string | null
  readonly activeNodeName?: string | null
}): Promise<ProxyRuntimeStatus> {
  const current = readState()
  const next: ProxyConfigState = {
    ...current,
    mode: input.mode,
    simpleProxy: input.simpleProxy !== undefined ? input.simpleProxy : current.simpleProxy,
    activeSubscriptionId:
      input.activeSubscriptionId !== undefined ? input.activeSubscriptionId : current.activeSubscriptionId,
    activeNodeName: input.activeNodeName !== undefined ? input.activeNodeName : current.activeNodeName,
  }
  writeState(next)
  return applyCurrentConfig()
}

export async function upsertSubscription(input: {
  readonly id?: string
  readonly name: string
  readonly url: string
}): Promise<ProxyRuntimeStatus> {
  const current = readState()
  const id = input.id?.trim() || `sub_${Date.now()}`
  const existing = current.subscriptions.find((s) => s.id === id)
  const updated: Subscription = existing
    ? { ...existing, name: input.name.trim(), url: input.url.trim() }
    : { id, name: input.name.trim(), url: input.url.trim(), nodes: [] }

  const subscriptions = existing
    ? current.subscriptions.map((s) => (s.id === id ? updated : s))
    : [...current.subscriptions, updated]

  writeState({
    ...current,
    activeSubscriptionId: current.activeSubscriptionId ?? id,
    subscriptions,
  })
  return getStatus()
}

export async function deleteSubscription(id: string): Promise<ProxyRuntimeStatus> {
  const current = readState()
  const subscriptions = current.subscriptions.filter((s) => s.id !== id)
  const activeRemoved = current.activeSubscriptionId === id
  writeState({
    ...current,
    activeSubscriptionId: activeRemoved ? (subscriptions[0]?.id ?? null) : current.activeSubscriptionId,
    activeNodeName: activeRemoved ? null : current.activeNodeName,
    subscriptions,
  })
  if (current.mode === "subscription" && activeRemoved) {
    return applyCurrentConfig()
  }
  return getStatus()
}

export async function fetchSubscription(id: string): Promise<ProxyRuntimeStatus> {
  const current = readState()
  const sub = current.subscriptions.find((s) => s.id === id)
  if (!sub) throw new Error(`Subscription not found: ${id}`)

  const res = await fetch(sub.url, {
    headers: { "User-Agent": "clash-verge/v1.7.7" },
    signal: AbortSignal.timeout(25_000),
  })
  if (!res.ok) throw new Error(`Failed to fetch subscription: HTTP ${res.status}`)
  const text = await res.text()
  const parsedNodes = parseSubscriptionContent(text)
  if (parsedNodes.length === 0) throw new Error("No valid proxy nodes found in subscription")

  const delayByName = new Map(sub.nodes.map((n) => [n.name, n.delay]))
  const mergedNodes = sortNodesByDelay(
    parsedNodes.map((n) => ({
      ...n,
      delay: delayByName.get(n.name) ?? null,
    })),
  )

  const updatedSub: Subscription = {
    ...sub,
    updatedAt: new Date().toISOString(),
    nodes: mergedNodes,
  }

  writeState({
    ...current,
    subscriptions: current.subscriptions.map((s) => (s.id === id ? updatedSub : s)),
  })

  if (current.mode === "subscription" && current.activeSubscriptionId === id) {
    return applyCurrentConfig()
  }
  return getStatus()
}

export async function testSubscriptionDelays(id: string): Promise<ProxyRuntimeStatus> {
  return withLock(async () => {
    const current = readState()
    const sub = current.subscriptions.find((s) => s.id === id)
    if (!sub) throw new Error(`Subscription not found: ${id}`)
    if (sub.nodes.length === 0) throw new Error("Subscription has no nodes to test")

    await startMihomo(sub.nodes, `test:${sub.id}:${sub.updatedAt ?? ""}:${sub.nodes.length}`)
    const ctrlPort = activeControllerPort
    if (!ctrlPort) throw new Error("Mihomo controller not available")

    const results = new Map<string, number>()
    const queue = [...sub.nodes]
    const workers = Array.from({ length: Math.min(8, queue.length) }, async () => {
      while (queue.length > 0) {
        const node = queue.shift()
        if (!node) break
        try {
          const url = `http://127.0.0.1:${ctrlPort}/proxies/${encodeURIComponent(node.name)}/delay?timeout=5000&url=${encodeURIComponent("https://www.gstatic.com/generate_204")}`
          const res = await fetch(url, { signal: AbortSignal.timeout(6_000) })
          if (!res.ok) {
            results.set(node.name, -1)
            continue
          }
          const data = (await res.json()) as { delay?: number }
          results.set(node.name, typeof data.delay === "number" && data.delay > 0 ? Math.round(data.delay) : -1)
        } catch {
          results.set(node.name, -1)
        }
      }
    })
    await Promise.all(workers)

    const testedNodes = sortNodesByDelay(
      sub.nodes.map((n) => ({
        ...n,
        delay: results.get(n.name) ?? -1,
      })),
    )

    const updatedSub: Subscription = {
      ...sub,
      nodes: testedNodes,
    }

    const latest = readState()
    writeState({
      ...latest,
      subscriptions: latest.subscriptions.map((s) => (s.id === id ? updatedSub : s)),
    })

    // Restore active subscription kernel or clean up temporary test kernel so nothing leaks
    if (latest.mode === "subscription" && latest.activeSubscriptionId) {
      const activeSub = latest.subscriptions.find((s) => s.id === latest.activeSubscriptionId)
      if (activeSub && activeSub.nodes.length > 0) {
        if (latest.activeSubscriptionId !== id) {
          await startMihomo(activeSub.nodes, `sub:${activeSub.id}:${activeSub.updatedAt ?? ""}:${activeSub.nodes.length}`)
        }
        const targetNode =
          activeSub.nodes.find((n) => n.name === latest.activeNodeName) ??
          activeSub.nodes.find((n) => n.delay !== null && n.delay > 0) ??
          activeSub.nodes.find((n) => n.delay !== -1) ??
          activeSub.nodes[0]!
        await selectMihomoNode(targetNode.name).catch(() => undefined)
        setProcessProxy(`http://127.0.0.1:${activeMixedPort}`)
      } else {
        stopMihomo()
        setProcessProxy(null)
      }
    } else if (latest.mode === "simple" && latest.simpleProxy?.startsWith("socks")) {
      const parsed = new URL(latest.simpleProxy)
      const socksNode: ProxyNode = {
        name: "simple-socks",
        type: "socks5",
        server: parsed.hostname,
        port: Number(parsed.port || 1080),
        delay: null,
        raw: {
          name: "simple-socks",
          type: "socks5",
          server: parsed.hostname,
          port: Number(parsed.port || 1080),
          ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
          ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
        },
      }
      await startMihomo([socksNode], `simple:${latest.simpleProxy}`)
      await selectMihomoNode("simple-socks")
      setProcessProxy(`http://127.0.0.1:${activeMixedPort}`)
    } else {
      stopMihomo()
    }

    return getStatus()
  })
}

export async function rotateOnRateLimit(): Promise<{ readonly switched: boolean; readonly from?: string; readonly to?: string }> {
  return withLock(async () => {
    const state = readState()
    if (state.mode !== "subscription") return { switched: false }

    const sub = state.subscriptions.find((s) => s.id === state.activeSubscriptionId) ?? state.subscriptions[0]
    if (!sub) return { switched: false }

    const testedHealthy = sortNodesByDelay(sub.nodes.filter((n) => n.delay !== null && n.delay > 0))
    const healthy = testedHealthy.length > 0 ? testedHealthy : sortNodesByDelay(sub.nodes.filter((n) => n.delay !== -1))
    if (healthy.length === 0) return { switched: false }

    const currentIndex = healthy.findIndex((n) => n.name === state.activeNodeName)
    const nextNode =
      healthy.length === 1
        ? healthy[0]!
        : healthy[(currentIndex + 1) % healthy.length]!

    if (nextNode.name === state.activeNodeName && healthy.length === 1) {
      return { switched: false }
    }

    await startMihomo(sub.nodes, `sub:${sub.id}:${sub.updatedAt ?? ""}:${sub.nodes.length}`)
    await selectMihomoNode(nextNode.name)
    setProcessProxy(`http://127.0.0.1:${activeMixedPort}`)

    writeState({
      ...state,
      activeSubscriptionId: sub.id,
      activeNodeName: nextNode.name,
    })

    return {
      switched: true,
      from: state.activeNodeName ?? undefined,
      to: nextNode.name,
    }
  })
}

function deduplicateNames(nodes: readonly Omit<ProxyNode, "delay">[]): ProxyNode[] {
  const seen = new Map<string, number>()
  return nodes.map((node) => {
    const base = node.name.trim() || `${node.type}-${node.server}:${node.port}`
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    const name = count === 0 ? base : `${base} (${count + 1})`
    return {
      ...node,
      name,
      delay: null,
      raw: { ...node.raw, name },
    }
  })
}

export function parseSubscriptionContent(content: string): ProxyNode[] {
  const trimmed = content.trim()
  if (!trimmed) return []

  // 1. Try Clash YAML
  try {
    const parsed = Bun.YAML.parse(trimmed) as { proxies?: unknown } | null
    if (parsed && typeof parsed === "object" && Array.isArray(parsed.proxies)) {
      const nodes: Omit<ProxyNode, "delay">[] = []
      for (const item of parsed.proxies) {
        if (!item || typeof item !== "object") continue
        const rec = item as Record<string, unknown>
        const type = typeof rec.type === "string" ? rec.type : ""
        const server = typeof rec.server === "string" ? rec.server : ""
        const port = Number(rec.port)
        const name = typeof rec.name === "string" ? rec.name : `${type}-${server}`
        if (!type || !server || !Number.isFinite(port) || port <= 0) continue
        nodes.push({ name, type, server, port, raw: rec })
      }
      if (nodes.length > 0) return deduplicateNames(nodes)
    }
  } catch {}

  // 2. Try Base64 or plain URI list
  let decoded = trimmed
  if (!trimmed.includes("://")) {
    try {
      decoded = Buffer.from(trimmed.replace(/\s+/g, ""), "base64").toString("utf8")
    } catch {}
  }

  const lines = decoded
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  const uriNodes: Omit<ProxyNode, "delay">[] = []
  for (const line of lines) {
    const node = parseProxyUri(line)
    if (node) uriNodes.push(node)
  }
  return deduplicateNames(uriNodes)
}

function parseProxyUri(uri: string): Omit<ProxyNode, "delay"> | null {
  try {
    if (uri.startsWith("vmess://")) {
      const jsonText = Buffer.from(uri.slice("vmess://".length), "base64").toString("utf8")
      const v = JSON.parse(jsonText) as Record<string, unknown>
      const server = String(v.add ?? "")
      const port = Number(v.port)
      if (!server || !Number.isFinite(port)) return null
      const name = String(v.ps ?? `vmess-${server}:${port}`)
      const raw: Record<string, unknown> = {
        name,
        type: "vmess",
        server,
        port,
        uuid: String(v.id ?? ""),
        alterId: Number(v.aid ?? 0),
        cipher: String(v.scy ?? "auto"),
        tls: v.tls === "tls",
        network: String(v.net ?? "tcp"),
        ...(v.sni ? { servername: String(v.sni) } : {}),
        ...(v.net === "ws"
          ? {
              "ws-opts": {
                path: String(v.path ?? "/"),
                ...(v.host ? { headers: { Host: String(v.host) } } : {}),
              },
            }
          : {}),
      }
      return { name, type: "vmess", server, port, raw }
    }

    if (uri.startsWith("ss://")) {
      const hashIdx = uri.indexOf("#")
      const tag = hashIdx >= 0 ? decodeURIComponent(uri.slice(hashIdx + 1)) : ""
      const body = (hashIdx >= 0 ? uri.slice(5, hashIdx) : uri.slice(5)).split("?")[0]!
      let method = ""
      let password = ""
      let server = ""
      let port = 0
      if (body.includes("@")) {
        const [userPart, hostPart] = body.split("@")
        const decodedUser = userPart!.includes(":") ? userPart! : Buffer.from(userPart!, "base64").toString("utf8")
        const colon = decodedUser.indexOf(":")
        method = decodedUser.slice(0, colon)
        password = decodedUser.slice(colon + 1)
        const lastColon = hostPart!.lastIndexOf(":")
        server = hostPart!.slice(0, lastColon).replace(/^\[|\]$/g, "")
        port = Number(hostPart!.slice(lastColon + 1))
      } else {
        const full = Buffer.from(body, "base64").toString("utf8")
        const atIdx = full.lastIndexOf("@")
        const userPart = full.slice(0, atIdx)
        const hostPart = full.slice(atIdx + 1)
        const colon = userPart.indexOf(":")
        method = userPart.slice(0, colon)
        password = userPart.slice(colon + 1)
        const lastColon = hostPart.lastIndexOf(":")
        server = hostPart.slice(0, lastColon).replace(/^\[|\]$/g, "")
        port = Number(hostPart.slice(lastColon + 1))
      }
      if (!server || !Number.isFinite(port) || port <= 0) return null
      const name = tag || `ss-${server}:${port}`
      return {
        name,
        type: "ss",
        server,
        port,
        raw: { name, type: "ss", server, port, cipher: method, password },
      }
    }

    const url = new URL(uri)
    const scheme = url.protocol.replace(/:$/, "").toLowerCase()
    const server = url.hostname.replace(/^\[|\]$/g, "")
    const port = Number(url.port || (scheme === "https" ? 443 : 80))
    const name = url.hash ? decodeURIComponent(url.hash.slice(1)) : `${scheme}-${server}:${port}`
    if (!server || !Number.isFinite(port) || port <= 0) return null

    if (scheme === "trojan") {
      return {
        name,
        type: "trojan",
        server,
        port,
        raw: {
          name,
          type: "trojan",
          server,
          port,
          password: decodeURIComponent(url.username),
          ...(url.searchParams.get("sni") ? { sni: url.searchParams.get("sni") } : {}),
          "skip-cert-verify": url.searchParams.get("allowInsecure") === "1",
        },
      }
    }

    if (scheme === "vless") {
      const security = url.searchParams.get("security") ?? ""
      const network = url.searchParams.get("type") ?? "tcp"
      return {
        name,
        type: "vless",
        server,
        port,
        raw: {
          name,
          type: "vless",
          server,
          port,
          uuid: decodeURIComponent(url.username),
          tls: security === "tls" || security === "reality",
          network,
          ...(url.searchParams.get("sni") ? { servername: url.searchParams.get("sni") } : {}),
          ...(url.searchParams.get("flow") ? { flow: url.searchParams.get("flow") } : {}),
          ...(network === "ws"
            ? {
                "ws-opts": {
                  path: url.searchParams.get("path") ?? "/",
                  ...(url.searchParams.get("host") ? { headers: { Host: url.searchParams.get("host") } } : {}),
                },
              }
            : {}),
        },
      }
    }

    if (scheme === "hysteria2" || scheme === "hy2") {
      return {
        name,
        type: "hysteria2",
        server,
        port,
        raw: {
          name,
          type: "hysteria2",
          server,
          port,
          password: decodeURIComponent(url.username),
          ...(url.searchParams.get("sni") ? { sni: url.searchParams.get("sni") } : {}),
          "skip-cert-verify": url.searchParams.get("insecure") === "1",
        },
      }
    }

    if (scheme === "socks5" || scheme === "socks" || scheme === "http" || scheme === "https") {
      const type = scheme === "socks" ? "socks5" : scheme
      return {
        name,
        type,
        server,
        port,
        raw: {
          name,
          type,
          server,
          port,
          ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
          ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
          ...(scheme === "https" ? { tls: true } : {}),
        },
      }
    }
  } catch {}
  return null
}
