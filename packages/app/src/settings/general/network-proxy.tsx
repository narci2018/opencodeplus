import { Component, createEffect, createMemo, createSignal, Show } from "solid-js"
import { Button } from "@opencode/ui/button"
import { Select } from "@opencode/ui/select"
import { Switch } from "@opencode/ui/switch"
import { TextInput } from "@opencode/ui/text-input"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform, type NetworkEgress } from "@/runtime/platform/platform"
import { useServerSDK } from "@/runtime/server/client"
import { showToast } from "@/shell/notifications/toast"
import { SettingsRow } from "@/settings/row"
import { SettingsList } from "@/settings/list"
import { formatNodeLabel, sortNodesByDelay, type ProxyRuntimeStatus } from "@/settings/network/shared"
import "@/settings/settings.css"

export const NetworkProxySetting: Component<{
  status?: ProxyRuntimeStatus
  onStatusChange?: (next: ProxyRuntimeStatus) => void
}> = (props) => {
  const language = useLanguage()
  const platform = usePlatform()
  const sdk = useServerSDK()

  const [value, setValue] = createSignal("")
  const [saving, setSaving] = createSignal(false)
  const [egress, setEgress] = createSignal<NetworkEgress | null>(null)
  const [egressError, setEgressError] = createSignal<string | null>(null)
  const [checking, setChecking] = createSignal(false)

  const subscriptionEnabled = () => props.status?.mode === "subscription"
  const subscriptions = () => props.status?.subscriptions ?? []

  const activeSubscription = createMemo(
    () =>
      subscriptions().find((sub) => sub.id === props.status?.activeSubscriptionId) ?? subscriptions()[0] ?? undefined,
  )

  const sortedNodes = createMemo(() => sortNodesByDelay(activeSubscription()?.nodes ?? []))

  const activeNode = createMemo(
    () => sortedNodes().find((n) => n.name === props.status?.activeNodeName) ?? sortedNodes()[0] ?? undefined,
  )

  createEffect(() => {
    setValue(props.status?.simpleProxy ?? "")
  })

  const applyMode = async (input: {
    mode: "simple" | "subscription"
    simpleProxy?: string | null
    activeSubscriptionId?: string | null
    activeNodeName?: string | null
  }) => {
    setSaving(true)
    try {
      const next = await sdk.api.experimental.network.proxyMode(input)
      props.onStatusChange?.(next)
      return next
    } finally {
      setSaving(false)
    }
  }

  const toggleSubscriptionMode = async (enabled: boolean) => {
    if (enabled && subscriptions().length === 0) {
      showToast({
        variant: "error",
        title: "请先添加并拉取订阅",
        description: "切换到「订阅」标签页添加订阅并拉取节点后再启用。",
      })
      return
    }
    const sub = activeSubscription()
    const firstHealthy = sub ? (sortNodesByDelay(sub.nodes).find((n) => n.delay !== -1) ?? sub.nodes[0]) : undefined
    try {
      const next = await applyMode({
        mode: enabled ? "subscription" : "simple",
        activeSubscriptionId: enabled ? (sub?.id ?? null) : props.status?.activeSubscriptionId,
        activeNodeName: enabled ? (props.status?.activeNodeName ?? firstHealthy?.name ?? null) : props.status?.activeNodeName,
      })
      showToast({
        variant: "success",
        icon: "circle-check",
        title: enabled ? "已启用订阅代理" : "已切换为简单代理模式",
        description: enabled && next.runningPort ? `本地内核端口: 127.0.0.1:${next.runningPort}` : undefined,
      })
    } catch (error) {
      showToast({
        variant: "error",
        title: "切换代理模式失败",
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const saveSimpleProxy = async () => {
    const input = value().trim()
    const stored = props.status?.simpleProxy ?? ""
    if (input === stored) return

    const url = input ? parseProxy(input) : undefined
    if (input && url === undefined) {
      showToast({ title: "代理地址无效，请输入 http://、https:// 或 socks5:// 地址" })
      return
    }

    try {
      await applyMode({ mode: "simple", simpleProxy: url ?? null })
      setValue(url ?? "")
      showToast({
        variant: "success",
        icon: "circle-check",
        title: url === undefined ? "代理已清除" : "简单代理已生效",
      })
    } catch (error) {
      setValue(stored)
      showToast({
        variant: "error",
        title: language.t("settings.general.row.networkProxy.failed"),
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const selectSubscription = async (subId: string) => {
    const sub = subscriptions().find((s) => s.id === subId)
    if (!sub) return
    const firstNode = sortNodesByDelay(sub.nodes).find((n) => n.delay !== -1) ?? sub.nodes[0]
    try {
      await applyMode({
        mode: "subscription",
        activeSubscriptionId: sub.id,
        activeNodeName: firstNode?.name ?? null,
      })
      showToast({
        variant: "success",
        icon: "circle-check",
        title: `已切换订阅「${sub.name}」`,
        description: firstNode ? `当前节点: ${firstNode.name}` : undefined,
      })
    } catch (error) {
      showToast({
        variant: "error",
        title: "切换订阅失败",
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const selectNode = async (nodeName: string) => {
    const sub = activeSubscription()
    if (!sub) return
    try {
      await applyMode({
        mode: "subscription",
        activeSubscriptionId: sub.id,
        activeNodeName: nodeName,
      })
      showToast({
        variant: "success",
        icon: "circle-check",
        title: "节点已切换",
        description: nodeName,
      })
    } catch (error) {
      showToast({
        variant: "error",
        title: "切换节点失败",
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const check = async () => {
    if (!platform.checkEgress) return
    setChecking(true)
    setEgressError(null)
    try {
      setEgress(await platform.checkEgress())
    } catch (error) {
      setEgress(null)
      setEgressError(error instanceof Error ? error.message : String(error))
    } finally {
      setChecking(false)
    }
  }

  return (
    <SettingsList>
      <SettingsRow
        title="启用订阅代理"
        description="默认使用简单 HTTP/SOCKS 代理；开启后将启动内置 Mihomo 内核，支持选择订阅节点并在遇到 429 限流时自动切换可用节点。"
      >
        <Switch
          checked={subscriptionEnabled()}
          disabled={saving()}
          onChange={toggleSubscriptionMode}
          aria-label="启用订阅代理"
        />
      </SettingsRow>

      <Show
        when={subscriptionEnabled()}
        fallback={
          <SettingsRow
            title={language.t("settings.general.row.networkProxy.title")}
            description="支持 http://、https:// 或 socks5:// 本地代理地址（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）。"
          >
            <div class="w-full sm:w-[280px]" data-action="settings-network-proxy">
              <TextInput
                type="text"
                appearance="base"
                value={value()}
                onInput={(event) => setValue(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void saveSimpleProxy()
                }}
                onBlur={() => void saveSimpleProxy()}
                placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
                disabled={saving()}
                spellcheck={false}
                autocorrect="off"
                autocomplete="off"
                autocapitalize="off"
                aria-label={language.t("settings.general.row.networkProxy.title")}
              />
            </div>
          </SettingsRow>
        }
      >
        <SettingsRow
          title="选择订阅"
          description="从已添加的订阅中选择当前使用的代理池（二级联动）。"
        >
          <div class="w-full sm:w-[280px]">
            <Select
              options={subscriptions()}
              current={activeSubscription()}
              value={(s) => s.id}
              label={(s) => `${s.name} (${s.nodes.length})`}
              placement="bottom-end"
              gutter={6}
              disabled={saving()}
              onSelect={(sub) => sub && void selectSubscription(sub.id)}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title="选择节点"
          description="按延迟升序排列；调用免费模型遇到 429 时会自动切换至延迟不为 -1 的可用节点。"
        >
          <div class="w-full sm:w-[280px]">
            <Select
              options={sortedNodes()}
              current={activeNode()}
              value={(n) => n.name}
              label={(n) => formatNodeLabel(n)}
              placement="bottom-end"
              gutter={6}
              disabled={saving() || sortedNodes().length === 0}
              onSelect={(node) => node && void selectNode(node.name)}
            />
          </div>
        </SettingsRow>

        <Show when={props.status?.runningPort}>
          <SettingsRow
            title="内核状态"
            description="Mihomo 本地混合代理端口已随机分配并启动，LLM 请求将自动通过该端口转发。"
          >
            <div class="text-12-medium text-[var(--text-strong)]">
              <code>127.0.0.1:{props.status?.runningPort}</code>
            </div>
          </SettingsRow>
        </Show>
      </Show>

      <Show when={platform.checkEgress}>
        <SettingsRow
          title={language.t("settings.general.row.networkProxy.egress.title")}
          description="检测当前后台服务通过代理连接公网的实际出口 IP。"
        >
          <div class="flex flex-col items-end gap-1.5">
            <div class="flex items-center gap-2">
              <Show when={egress()}>
                <span class="text-xs text-[var(--text-weak)]">
                  {language.t("settings.general.row.networkProxy.egress.ip")}:{" "}
                  <code>{egress()?.ip ?? language.t("settings.general.row.networkProxy.egress.unavailable")}</code>
                </span>
              </Show>
              <Button
                size="small"
                variant="outline"
                disabled={checking()}
                onClick={check}
                data-action="settings-network-proxy-egress"
              >
                {language.t(
                  checking()
                    ? "settings.general.row.networkProxy.egress.checking"
                    : "settings.general.row.networkProxy.egress.check",
                )}
              </Button>
            </div>
            <Show when={egressError()}>
              <p class="text-xs text-[var(--text-error)]">
                {language.t("settings.general.row.networkProxy.egress.failed")}: {egressError()}
              </p>
            </Show>
          </div>
        </SettingsRow>
      </Show>
    </SettingsList>
  )
}

/** The proxy address the runtime accepts, or nothing when the input cannot be one. */
function parseProxy(input: string) {
  if (!URL.canParse(input)) return undefined
  const url = new URL(input)

  if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "socks5:" && url.protocol !== "socks:") {
    return undefined
  }

  if (!url.hostname || url.pathname !== "/" || url.search || url.hash) return undefined

  return url.href.replace(/\/$/, "")
}
