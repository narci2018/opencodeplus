import type { useServerSDK } from "@/runtime/server/client"

export type ProxyRuntimeStatus = Awaited<
  ReturnType<ReturnType<typeof useServerSDK>["api"]["experimental"]["network"]["proxyState"]>
>
export type SubscriptionItem = ProxyRuntimeStatus["subscriptions"][number]
export type SubscriptionNode = SubscriptionItem["nodes"][number]

export function sortNodesByDelay(nodes: readonly SubscriptionNode[]): SubscriptionNode[] {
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

export function formatNodeLabel(node: SubscriptionNode): string {
  const delayText =
    node.delay === null ? "未测速" : node.delay === -1 ? "不可用 (-1)" : `${node.delay}ms`
  return `${node.name} [${node.type}] · ${delayText}`
}
