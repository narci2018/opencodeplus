import { Component, For, Show, createSignal } from "solid-js"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Select } from "@opencode/ui/select"
import { TextInput } from "@opencode/ui/text-input"
import { useServerSDK } from "@/runtime/server/client"
import { showToast } from "@/shell/notifications/toast"
import { formatNodeLabel, sortNodesByDelay, type ProxyRuntimeStatus, type SubscriptionItem } from "./shared"

export const NetworkSubscriptions: Component<{
  status: ProxyRuntimeStatus | undefined
  onStatusChange: (next: ProxyRuntimeStatus) => void
}> = (props) => {
  const sdk = useServerSDK()

  const [editingId, setEditingId] = createSignal<string | undefined>(undefined)
  const [name, setName] = createSignal("")
  const [url, setUrl] = createSignal("")
  const [saving, setSaving] = createSignal(false)
  const [fetchingId, setFetchingId] = createSignal<string | null>(null)
  const [testingId, setTestingId] = createSignal<string | null>(null)
  const [selectedNodes, setSelectedNodes] = createSignal<Record<string, string>>({})

  const resetForm = () => {
    setEditingId(undefined)
    setName("")
    setUrl("")
  }

  const startEdit = (sub: SubscriptionItem) => {
    setEditingId(sub.id)
    setName(sub.name)
    setUrl(sub.url)
  }

  const saveSubscription = async () => {
    const trimmedName = name().trim()
    const trimmedUrl = url().trim()
    if (!trimmedName || !trimmedUrl) {
      showToast({ variant: "error", title: "请填写订阅名称和订阅链接" })
      return
    }
    if (!URL.canParse(trimmedUrl)) {
      showToast({ variant: "error", title: "订阅链接格式无效" })
      return
    }
    setSaving(true)
    try {
      const next = await sdk.api.experimental.network.subscriptionsUpsert({
        id: editingId(),
        name: trimmedName,
        url: trimmedUrl,
      })
      props.onStatusChange(next)
      resetForm()
      showToast({
        variant: "success",
        icon: "circle-check",
        title: editingId() ? "订阅已更新" : "订阅已添加",
      })
    } catch (error) {
      showToast({
        variant: "error",
        title: "保存订阅失败",
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSaving(false)
    }
  }

  const removeSubscription = async (sub: SubscriptionItem) => {
    try {
      const next = await sdk.api.experimental.network.subscriptionsDelete({ id: sub.id })
      props.onStatusChange(next)
      if (editingId() === sub.id) resetForm()
      showToast({ variant: "default", title: `已删除订阅「${sub.name}」` })
    } catch (error) {
      showToast({
        variant: "error",
        title: "删除订阅失败",
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const pullSubscription = async (sub: SubscriptionItem) => {
    setFetchingId(sub.id)
    try {
      const next = await sdk.api.experimental.network.subscriptionsFetch({ id: sub.id })
      props.onStatusChange(next)
      const updated = next.subscriptions.find((item) => item.id === sub.id)
      showToast({
        variant: "success",
        icon: "circle-check",
        title: "拉取订阅成功",
        description: `共解析 ${updated?.nodes.length ?? 0} 个节点`,
      })
    } catch (error) {
      showToast({
        variant: "error",
        title: "拉取订阅失败",
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setFetchingId(null)
    }
  }

  const testLatency = async (sub: SubscriptionItem) => {
    setTestingId(sub.id)
    try {
      const next = await sdk.api.experimental.network.subscriptionsTest({ id: sub.id })
      props.onStatusChange(next)
      const updated = next.subscriptions.find((item) => item.id === sub.id)
      const healthy = updated?.nodes.filter((n) => n.delay !== null && n.delay > 0).length ?? 0
      showToast({
        variant: "success",
        icon: "circle-check",
        title: "节点延迟测试完成",
        description: `${healthy} / ${updated?.nodes.length ?? 0} 个节点可用，已按延迟升序排列`,
      })
    } catch (error) {
      showToast({
        variant: "error",
        title: "测延迟失败",
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setTestingId(null)
    }
  }

  const subscriptions = () => props.status?.subscriptions ?? []

  return (
    <div class="flex flex-col gap-5" data-action="settings-network-subscriptions">
      <div class="rounded-lg border border-[var(--border-weak-base)] bg-[var(--surface-raised-base)] p-4">
        <div class="mb-3 text-13-medium text-[var(--text-strong)]">
          {editingId() ? "编辑订阅" : "添加新订阅"}
        </div>
        <div class="flex flex-col gap-3 sm:flex-row">
          <div class="w-full sm:w-[180px]">
            <TextInput
              type="text"
              appearance="base"
              value={name()}
              onInput={(e) => setName(e.currentTarget.value)}
              placeholder="订阅名称（如：机场 A）"
              disabled={saving()}
            />
          </div>
          <div class="min-w-0 flex-1">
            <TextInput
              type="text"
              appearance="base"
              value={url()}
              onInput={(e) => setUrl(e.currentTarget.value)}
              placeholder="Clash YAML 或 Base64 订阅链接 (https://...)"
              disabled={saving()}
            />
          </div>
          <div class="flex shrink-0 items-center gap-2">
            <Button variant="contrast" size="small" disabled={saving()} onClick={saveSubscription}>
              {saving() ? "保存中…" : editingId() ? "保存修改" : "添加订阅"}
            </Button>
            <Show when={editingId()}>
              <Button variant="ghost" size="small" onClick={resetForm}>
                取消
              </Button>
            </Show>
          </div>
        </div>
      </div>

      <Show
        when={subscriptions().length > 0}
        fallback={
          <div class="rounded-lg border border-dashed border-[var(--border-weak-base)] px-4 py-8 text-center text-13-regular text-[var(--text-weak)]">
            暂无订阅。请在上方添加 Clash / V2Ray 订阅链接，然后拉取并测试节点延迟。
          </div>
        }
      >
        <div class="flex flex-col gap-3">
          <For each={subscriptions()}>
            {(sub) => {
              const sortedNodes = () => sortNodesByDelay(sub.nodes)
              const currentNodeName = () => {
                const picked = selectedNodes()[sub.id]
                if (picked) return picked
                if (props.status?.activeSubscriptionId === sub.id && props.status.activeNodeName) {
                  return props.status.activeNodeName
                }
                return sortedNodes()[0]?.name
              }
              const currentNode = () => sortedNodes().find((n) => n.name === currentNodeName()) ?? sortedNodes()[0]
              const healthyCount = () => sub.nodes.filter((n) => n.delay !== null && n.delay > 0).length

              return (
                <div class="rounded-lg border border-[var(--border-weak-base)] bg-[var(--surface-raised-base)] p-4">
                  <div class="flex flex-wrap items-start justify-between gap-3">
                    <div class="min-w-0 flex-1">
                      <div class="flex items-center gap-2">
                        <span class="text-14-medium text-[var(--text-strong)]">{sub.name}</span>
                        <span class="rounded bg-[var(--surface-base)] px-1.5 py-0.5 text-11-regular text-[var(--text-weak)]">
                          {sub.nodes.length} 节点 · {healthyCount()} 可用
                        </span>
                      </div>
                      <div class="mt-1 truncate text-12-regular text-[var(--text-weak)]">{sub.url}</div>
                      <Show when={sub.updatedAt}>
                        <div class="mt-0.5 text-11-regular text-[var(--text-weaker)]">
                          最近拉取: {new Date(sub.updatedAt!).toLocaleString()}
                        </div>
                      </Show>
                    </div>

                    <div class="flex shrink-0 items-center gap-2">
                      <Button
                        size="small"
                        variant="outline"
                        disabled={fetchingId() === sub.id}
                        onClick={() => pullSubscription(sub)}
                      >
                        <Icon name="refresh" size="small" />
                        <span>{fetchingId() === sub.id ? "拉取中…" : "拉取订阅"}</span>
                      </Button>
                      <Button
                        size="small"
                        variant="outline"
                        disabled={testingId() === sub.id || sub.nodes.length === 0}
                        onClick={() => testLatency(sub)}
                      >
                        <Icon name="activity" size="small" />
                        <span>{testingId() === sub.id ? "测速中…" : "测延迟"}</span>
                      </Button>
                      <IconButton
                        icon={<Icon name="edit" size="small" />}
                        size="small"
                        variant="ghost"
                        aria-label="编辑订阅"
                        onClick={() => startEdit(sub)}
                      />
                      <IconButton
                        icon={<Icon name="trash" size="small" />}
                        size="small"
                        variant="ghost"
                        aria-label="删除订阅"
                        onClick={() => removeSubscription(sub)}
                      />
                    </div>
                  </div>

                  <div class="mt-3 flex flex-col gap-2 border-t border-[var(--border-weak-base)] pt-3 sm:flex-row sm:items-center">
                    <span class="shrink-0 text-12-medium text-[var(--text-weak)]">节点列表（按延迟升序）：</span>
                    <Show
                      when={sortedNodes().length > 0}
                      fallback={<span class="text-12-regular text-[var(--text-weaker)]">请先点击「拉取订阅」</span>}
                    >
                      <div class="min-w-0 flex-1">
                        <Select
                          class="network-node-select"
                          contentClass="network-node-select-content"
                          options={sortedNodes()}
                          current={currentNode()}
                          value={(n) => n.name}
                          label={(n) => formatNodeLabel(n)}
                          placement="bottom-start"
                          gutter={6}
                          onSelect={(node) => {
                            if (!node) return
                            setSelectedNodes((prev) => ({ ...prev, [sub.id]: node.name }))
                          }}
                        />
                      </div>
                    </Show>
                  </div>
                </div>
              )
            }}
          </For>
        </div>
      </Show>
    </div>
  )
}
