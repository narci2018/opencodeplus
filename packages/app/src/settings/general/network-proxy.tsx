import { Component, createEffect, createMemo, createSignal, Match, Show, Switch } from "solid-js"
import { Button } from "@opencode/ui/button"
import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { Select } from "@opencode/ui/select"
import { TextInput } from "@opencode/ui/text-input"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform, type NetworkEgress } from "@/runtime/platform/platform"
import { useServerSDK } from "@/runtime/server/client"
import { showToast } from "@/shell/notifications/toast"
import { SettingsRow } from "@/settings/row"
import { SettingsList } from "@/settings/list"
import { formatNodeLabel, sortNodesByDelay, type ProxyRuntimeStatus } from "@/settings/network/shared"
import "@/settings/settings.css"
import "@/settings/network/network.css"

type ProxyMode = "direct" | "simple" | "subscription"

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

  const mode = (): ProxyMode => props.status?.mode ?? "direct"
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
    mode: ProxyMode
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

  const switchMode = async (nextMode: ProxyMode) => {
    if (nextMode === mode()) return

    if (nextMode === "subscription" && subscriptions().length === 0) {
      showToast({
        variant: "error",
        title: "请先添加并拉取订阅",
        description: "切换到「订阅」标签页添加订阅并拉取节点后再启用。",
      })
      return
    }

    const sub = activeSubscription()
    const firstHealthy = sub
      ? (sortNodesByDelay(sub.nodes).find((n) => n.delay !== null && n.delay > 0) ??
        sortNodesByDelay(sub.nodes).find((n) => n.delay !== -1) ??
        sub.nodes[0])
      : undefined

    try {
      const next = await applyMode({
        mode: nextMode,
        activeSubscriptionId: nextMode === "subscription" ? (sub?.id ?? null) : props.status?.activeSubscriptionId,
        activeNodeName:
          nextMode === "subscription"
            ? (props.status?.activeNodeName ?? firstHealthy?.name ?? null)
            : props.status?.activeNodeName,
      })
      const titles: Record<ProxyMode, string> = {
        direct: "已切换为直连模式（已释放代理内核资源）",
        simple: "已切换为简单代理模式",
        subscription: "已启用订阅代理模式",
      }
      showToast({
        variant: "success",
        icon: "circle-check",
        title: titles[nextMode],
        description:
          nextMode === "subscription" && next.runningPort
            ? `本地内核端口: 127.0.0.1:${next.runningPort}`
            : undefined,
      })
    } catch (error) {
      showToast({
        variant: "error",
        title: "切换网络模式失败",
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
        title: url === undefined ? "简单代理已清除" : "简单代理已生效",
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
    const firstNode =
      sortNodesByDelay(sub.nodes).find((n) => n.delay !== null && n.delay > 0) ??
      sortNodesByDelay(sub.nodes).find((n) => n.delay !== -1) ??
      sub.nodes[0]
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
        title="网络代理模式"
        description="支持直连、简单 HTTP/SOCKS5 代理、以及内置 Mihomo 订阅代理三种模式；仅作用于本应用进程，不影响系统级其他代理。"
      >
        <SegmentedControl
          value={mode()}
          disabled={saving()}
          onChange={(val) => {
            if (val === "direct" || val === "simple" || val === "subscription") {
              void switchMode(val)
            }
          }}
        >
          <SegmentedControlItem value="direct">直连模式</SegmentedControlItem>
          <SegmentedControlItem value="simple">简单代理</SegmentedControlItem>
          <SegmentedControlItem value="subscription">订阅代理</SegmentedControlItem>
        </SegmentedControl>
      </SettingsRow>

      <Switch>
        <Match when={mode() === "direct"}>
          <SettingsRow
            title="直连状态"
            description="当前所有模型调用直接连接目标服务器，不加载任何代理内核，无额外端口或进程占用。"
          >
            <span class="text-12-medium text-[var(--text-weak)]">已启用直连（内核未运行）</span>
          </SettingsRow>
        </Match>

        <Match when={mode() === "simple"}>
          <SettingsRow
            title={language.t("settings.general.row.networkProxy.title")}
            description="支持 http://、https:// 或 socks5:// 本地代理地址（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）。"
          >
            <div class="w-full sm:w-[320px]" data-action="settings-network-proxy">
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
        </Match>

        <Match when={mode() === "subscription"}>
          <SettingsRow
            title="选择订阅"
            description="从已添加的订阅中选择当前使用的代理池（二级联动）。"
          >
            <div class="w-full sm:w-[340px]">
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
            description="按延迟升序排列；调用免费模型遇到 429 时会自动切换至延迟不为 -1 且未超时的可用节点。"
          >
            <div class="w-full sm:w-[480px]">
              <Select
                class="network-node-select"
                contentClass="network-node-select-content"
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
              description="Mihomo 本地混合代理端口已随机分配（仅监听 127.0.0.1，不影响系统级代理），关闭订阅模式后自动销毁。"
            >
              <div class="text-12-medium text-[var(--text-strong)]">
                <code>127.0.0.1:{props.status?.runningPort}</code>
              </div>
            </SettingsRow>
          </Show>
        </Match>
      </Switch>

      <Show when={platform.checkEgress}>
        <SettingsRow
          title={language.t("settings.general.row.networkProxy.egress.title")}
          description="检测当前后台服务通过代理或直连访问公网的实际出口 IP。"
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
