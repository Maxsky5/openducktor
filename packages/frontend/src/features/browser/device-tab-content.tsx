import type { BrowserTabSummary } from "@openducktor/contracts";
import type { ReactElement } from "react";
import { LoadErrorView } from "./browser-page-replacement";
import type { BrowserTabContentProps } from "./browser-tab-content";
import { BrowserToolbar } from "./components/browser-toolbar";
import type { DeviceTabs } from "./device-tabs";
import { useBrowserTabPage } from "./use-browser-tab-page";

/** A dev page of another runner that this computer renders in the panel. */
export function DeviceTabContent({
  tab,
  deviceTabs,
  isShown,
  addressFocusRequest,
}: Omit<BrowserTabContentProps, "tab"> & {
  tab: BrowserTabSummary;
  deviceTabs: DeviceTabs;
}): ReactElement {
  const { tabId } = tab;
  const replacement = tab.error ? (
    <LoadErrorView
      error={tab.error}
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
      />
      <div className="relative min-h-0 flex-1 overflow-hidden" {...page.slotProps}>
        {replacement}
      </div>
    </div>
  );
}
