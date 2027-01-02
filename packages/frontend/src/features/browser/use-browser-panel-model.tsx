import { useBrowserLinkSource } from "@/lib/use-browser-link-source";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { browserUnavailable } from "@openducktor/frontend-core/browser/browser-view";
import { embeddedRunner } from "@openducktor/frontend-core/connection/runner-selection";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import {
  BROWSER_TAB_LIMIT,
  browserEngineNotReadyMessage,
  type BrowserTabOwner,
  browserTabOwnerKey,
} from "@openducktor/contracts";
import { HostBrowserClientError } from "@openducktor/host-client";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { toast } from "sonner";
import {
  type BrowserTabViewProps,
  type SessionPanelBrowserModel,
  sessionPanelOwnerKey,
} from "@/features/session-panels";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { loopbackLink } from "@openducktor/frontend-core/browser/browser-links";
import { BrowserLauncher } from "./browser-new-tab";

import { BrowserRuntimeScope, useBrowserRunners, type BrowserRuntime } from "./browser-runtime";
import { BrowserTabContent } from "./browser-tab-content";
import { browserTabPanelOwner } from "./browser-tab-placement";
import { DeviceTabContent } from "./device-tab-content";
import { type DeviceTabs, useDeviceTabList, useDeviceTabs } from "./device-tabs";
import type { BrowserTabsSnapshot } from "@openducktor/frontend-core/browser/browser-tabs-store";

/** The browser tabs of one task or Workspace Session, for its session panels. */
export const useBrowserPanelModel = (
  owner: BrowserTabOwner | null,
  runnerId?: string | null,
): SessionPanelBrowserModel | null => {
  const { data } = useRunners();
  const { host } = useClientConnection();
  const runner =
    runnerId === undefined
      ? embeddedRunner(data)
      : data?.runners.find((r) => r.runnerId === runnerId);
  const runtimes = useBrowserRunners();
  const runtime = runner && runtimes.get(runner.runnerId);
  const runnerKey = runner?.runnerId;
  const source = useBrowserLinkSource(runner?.runnerId, owner?.workspaceId);
  const blocked = !runner
    ? "Select a runner for this work."
    : runtime && runtime.surface !== "live"
      ? null
      : browserUnavailable(host, runner);
  const snapshot = useSyncExternalStore(
    runtime?.store.subscribe ?? subscribeNone,
    runtime?.store.getSnapshot ?? noSnapshot,
  );
  const deviceTabs = useDeviceTabs();
  const devicePages = useDeviceTabList(deviceTabs);
  const ownerKey = owner === null ? null : browserTabOwnerKey(owner);
  const closingTabIds = useSyncExternalStore(
    runtime?.closingTabs.subscribe ?? subscribeNone,
    runtime?.closingTabs.ids ?? noIds,
  );
  const readOpeningTabIds = useCallback(
    (): ReadonlySet<string> =>
      !runtime || ownerKey === null ? NO_TAB_IDS : runtime.openingTabs.ids(ownerKey),
    [ownerKey, runtime],
  );
  const openingTabIds = useSyncExternalStore(
    runtime?.openingTabs.subscribe ?? subscribeNone,
    readOpeningTabIds,
  );

  const tabs = useMemo(
    () =>
      !snapshot || ownerKey === null
        ? []
        : [...snapshot.tabs.values(), ...devicePages.values()].filter(
            (tab) => tab.runnerId === runnerKey && browserTabOwnerKey(tab.owner) === ownerKey,
          ),
    [devicePages, snapshot, ownerKey, runnerKey],
  );

  return useMemo(() => {
    if (!owner || !runtime || !snapshot || !ownerKey) return null;
    const { openingTabs, closingTabs, requests, store } = runtime;
    /** This computer renders the page, so it needs no browser and no video on the runner. */
    const openOnDevice = async (tabId: string, url: string) => {
      const preview = source?.preview;
      if (!preview || !deviceTabs) throw new Error("Reconnect to the runner to open this page.");
      const { runnerId } = runtime;
      await deviceTabs.open({ tabId, runnerId, owner, url }, () => preview(tabId, url));
      openingTabs.remove(ownerKey, tabId);
    };
    const openOnRunner = async (tabId: string, address: string | null) => {
      openingTabs.add(ownerKey, tabId);
      try {
        await requests.open({ owner, tabId, address });
        await store.untilListed(tabId);
      } catch (cause) {
        openingTabs.remove(ownerKey, tabId);
        toast.error("Could not open the browser tab", { description: errorMessage(cause) });
        throw cause;
      }
    };
    const openTab = async (tabId: string, address: string | null) => {
      if (!source?.preview) return openOnRunner(tabId, address);
      if (address === null) return openingTabs.add(ownerKey, tabId, true);
      const local = loopbackLink(address);
      return local ? openOnDevice(tabId, local) : openOnRunner(tabId, address);
    };
    const closeTab = async (tabId: string) => {
      if (devicePages.has(tabId)) await deviceTabs?.close(tabId);
      if (openingTabs.choosing(tabId)) {
        openingTabs.remove(ownerKey, tabId);
        return;
      }
      if (devicePages.has(tabId)) return;
      closingTabs.add(tabId);
      try {
        await requests.close(tabId);
      } catch (cause) {
        closingTabs.remove(tabId);
        throw cause;
      }
    };
    const panelOwner = browserTabPanelOwner(owner);
    const engine = snapshot.engine;
    return {
      source,
      scopeKey: sessionPanelOwnerKey(panelOwner),
      tabView: (props) => (
        <BrowserRuntimeScope runtime={runtime}>
          {openingTabs.choosing(props.tab.entry.tabId) ? (
            <BrowserLauncher
              tabId={props.tab.entry.tabId}
              workspaceId={owner.workspaceId}
              addressFocusRequest={props.addressFocusRequest}
              blocked={blocked}
              openOnDevice={(url) => openOnDevice(props.tab.entry.tabId, url)}
              openOnRunner={(url) => openOnRunner(props.tab.entry.tabId, url)}
            />
          ) : (
            renderBrowserPanelTab(props, deviceTabs)
          )}
        </BrowserRuntimeScope>
      ),
      tabs,
      isSynced: !!runner && snapshot.status === "ready" && engine !== null,
      startBlockedReason:
        blocked ?? browserStartBlockedReason(snapshot, tabs.length, runtime.surface),
      openingTabIds,
      closingTabIds,
      openTab,
      startTab: (tabId) => {
        runtime.requests.start(tabId).catch((cause: unknown) => {
          // The tab shows a host failure, and a missing tab leaves the panel.
          if (cause instanceof HostBrowserClientError) return;
          toast.error("Could not load the browser tab", { description: errorMessage(cause) });
        });
      },
      closeTab,
    } satisfies SessionPanelBrowserModel;
  }, [
    source,
    deviceTabs,
    devicePages,
    ownerKey,
    runner,
    blocked,
    closingTabIds,
    openingTabIds,
    owner,
    runtime,
    snapshot,
    tabs,
  ]);
};

const subscribeNone = () => () => {};
const noSnapshot = () => null;
const noIds = () => NO_TAB_IDS;
const NO_TAB_IDS: ReadonlySet<string> = new Set();

/**
 * Why the Browser card cannot open a tab now. The engine matters only in Electron: web runner tabs
 * show their pages in iframes of this browser.
 */
const browserStartBlockedReason = (
  snapshot: BrowserTabsSnapshot,
  ownerTabCount: number,
  surface: BrowserRuntime["surface"],
): string | null => {
  const { engine } = snapshot;

  if (snapshot.status === "error") {
    return `Browser tabs are not available: ${snapshot.error ?? "the host did not answer."}`;
  }
  if (snapshot.status === "loading" || engine === null) {
    return "Browser tabs are loading.";
  }
  if (surface === "electron" && engine.kind !== "ready") {
    return browserEngineNotReadyMessage(engine);
  }
  if (ownerTabCount >= BROWSER_TAB_LIMIT) {
    return `Close a browser tab to open another. The limit is ${BROWSER_TAB_LIMIT} browser tabs.`;
  }
  return null;
};

/** Fills the browser tabs of session panels. */
const renderBrowserPanelTab = (
  { tab: { entry, tab }, ...view }: BrowserTabViewProps,
  deviceTabs: DeviceTabs | null,
) =>
  tab && deviceTabs?.tabs().has(entry.tabId) ? (
    <DeviceTabContent tab={tab} deviceTabs={deviceTabs} {...view} />
  ) : (
    <BrowserTabContent tab={tab} {...view} />
  );
