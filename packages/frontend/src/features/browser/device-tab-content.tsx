import { loopbackLink } from "@openducktor/frontend-core/browser/browser-links";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import type { ReactElement } from "react";
import { systemLink } from "@/lib/link-open";
import { useShellPlatform } from "@/lib/shell-platform";
import { useBrowserLinkSource } from "@/lib/use-browser-link-source";
import { LoadErrorView } from "./browser-page-replacement";
import type { ListedTabContentProps } from "./browser-tab-content";
import { BrowserToolbar } from "./components/browser-toolbar";
import type { DeviceTabs } from "./device-tabs";
import { useBrowserTabPage } from "./use-browser-tab-page";

/** A dev page of another runner that this computer renders in the panel. */
export function DeviceTabContent({
  tab,
  deviceTabs,
  isShown,
  addressFocusRequest,
}: ListedTabContentProps & { deviceTabs: DeviceTabs }): ReactElement {
  const { tabId } = tab;
  const runner = useRunners().data?.runners.find(({ runnerId }) => runnerId === tab.runnerId);
  const source = useBrowserLinkSource(tab.runnerId, tab.owner.workspaceId);
  const { openExternalUrl } = useShellPlatform();
  const { error } = tab;
  const replacement = error ? (
    <LoadErrorView
      error={error}
      openExternal={() => systemLink(error.url, source).open(openExternalUrl)}
      reload={() => deviceTabs.navigate(tabId, { kind: "reload" })}
    />
  ) : null;
  const page = useBrowserTabPage({ tabId, isShown, addressFocusRequest, replacement });
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="browser-tab-view">
      <BrowserToolbar
        tab={tab}
        {...page.toolbar}
        onNavigate={(navigation) => deviceTabs.navigate(tabId, navigation)}
        tools={null}
        // Only loopback requests go to the runner. This computer loads other sites itself.
        servedBy={loopbackLink(tab.url) ? runner : undefined}
      />
      <div className="relative min-h-0 flex-1 overflow-hidden" {...page.slotProps}>
        {replacement}
      </div>
    </div>
  );
}
