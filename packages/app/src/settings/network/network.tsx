import { Component, createResource, createSignal } from "solid-js"
import { Tabs } from "@opencode/ui/tabs"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { NetworkProxySetting } from "../general/network-proxy"
import { NetworkSubscriptions } from "./subscriptions"
import type { ProxyRuntimeStatus } from "./shared"
import "@/settings/settings.css"
import "./network.css"

export const SettingsNetwork: Component = () => {
  const language = useLanguage()
  const sdk = useServerSDK()
  const [activeTab, setActiveTab] = createSignal<"settings" | "subscriptions">("settings")
  const [status, { mutate }] = createResource(
    () => sdk.api.experimental.network.proxyState(),
  )

  const handleStatusChange = (next: ProxyRuntimeStatus) => {
    mutate(next)
  }

  return (
    <div class="settings-list-screen" data-action="settings-network">
      <div class="settings-heading">
        <h1 class="settings-heading-title">{language.t("settings.network.title")}</h1>
        <p class="settings-heading-description">{language.t("settings.network.description")}</p>
      </div>

      <div class="settings-tab-body">
        <Tabs
          variant="pill"
          value={activeTab()}
          onChange={(value) => {
            if (value === "settings" || value === "subscriptions") setActiveTab(value)
          }}
          class="settings-subtabs"
        >
          <Tabs.List>
            <Tabs.Trigger value="settings">{language.t("settings.network.tab.settings")}</Tabs.Trigger>
            <Tabs.Trigger value="subscriptions">{language.t("settings.network.tab.subscriptions")}</Tabs.Trigger>
          </Tabs.List>

          <Tabs.Content value="settings">
            <NetworkProxySetting status={status()} onStatusChange={handleStatusChange} />
          </Tabs.Content>

          <Tabs.Content value="subscriptions">
            <NetworkSubscriptions status={status()} onStatusChange={handleStatusChange} />
          </Tabs.Content>
        </Tabs>
      </div>
    </div>
  )
}
