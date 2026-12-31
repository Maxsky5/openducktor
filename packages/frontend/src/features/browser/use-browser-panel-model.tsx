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
  type BrowserTabView,
  type SessionPanelBrowserModel,
  sessionPanelOwnerKey,
} from "@/features/session-panels";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { BrowserBridge } from "@/lib/shell-bridge";

import { BrowserRuntimeContext, useBrowserRunners, useBrowserRuntime } from "./browser-runtime";
import { BrowserTabContent } from "./browser-tab-content";
import { browserTabPanelOwner } from "./browser-tab-placement";
import type { BrowserTabsSnapshot } from "@openducktor/frontend-core/browser/browser-tabs-store";

/** The browser tabs of one task or Workspace Session, for its session panels. */
export const useBrowserPanelModel = (
  owner: BrowserTabOwner | null,
  runnerId?: string | null,
): SessionPanelBrowserModel | null => {
  const local = useBrowserRuntime();
  const { data } = useRunners();
  const { host } = useClientConnection();
  const runner =
    runnerId === undefined
      ? embeddedRunner(data)
      : data?.runners.find((r) => r.runnerId === runnerId);
  const selected = useBrowserRunners().get(runner?.runnerId ?? "");
  // Keep the subscriptions mounted while the list loads. Only a selected runtime can own a panel.
  const runtime = selected ?? local;
  const source = useBrowserLinkSource(runner?.runnerId, owner?.workspaceId);
  const blocked = !runner
    ? "Select a runner for this work."
    : runtime.own
      ? null
      : browserUnavailable(host, runner);
  const snapshot = useSyncExternalStore(runtime.store.subscribe, runtime.store.getSnapshot);
  const ownerKey = owner === null ? null : browserTabOwnerKey(owner);
  const closingTabIds = useSyncExternalStore(
    runtime.closingTabs.subscribe,
    runtime.closingTabs.ids,
  );
  const readOpeningTabIds = useCallback(
    (): ReadonlySet<string> => (ownerKey === null ? NO_TAB_IDS : runtime.openingTabs.ids(ownerKey)),
    [ownerKey, runtime],
  );
  const openingTabIds = useSyncExternalStore(runtime.openingTabs.subscribe, readOpeningTabIds);

  const openTab = useCallback(
    (tabId: string, address: string | null, tabOwner: BrowserTabOwner): Promise<void> => {
      const tabOwnerKey = browserTabOwnerKey(tabOwner);
      runtime.openingTabs.add(tabOwnerKey, tabId);
      return runtime.requests
        .open({ owner: tabOwner, tabId, address })
        .then(() => runtime.store.untilListed(tabId))
        .catch((cause: unknown) => {
          runtime.openingTabs.remove(tabOwnerKey, tabId);
          toast.error("Could not open the browser tab", { description: errorMessage(cause) });
          throw cause;
        });
    },
    [runtime],
  );

  // A closed tab stays hidden in every view: it leaves when the host list no longer has it.
  const closeTab = useCallback(
    (tabId: string): Promise<void> => {
      runtime.closingTabs.add(tabId);
      return runtime.requests.close(tabId).catch((cause: unknown) => {
        runtime.closingTabs.remove(tabId);
        throw cause;
      });
    },
    [runtime],
  );

  const tabs = useMemo(
    () =>
      !runner || ownerKey === null
        ? []
        : Array.from(snapshot.tabs.values()).filter(
            (tab) => browserTabOwnerKey(tab.owner) === ownerKey,
          ),
    [snapshot.tabs, ownerKey, runner],
  );

  return useMemo(() => {
    if (owner === null || !selected) return null;
    const panelOwner = browserTabPanelOwner(owner);
    const engine = snapshot.engine;
    return {
      source,
      scopeKey: sessionPanelOwnerKey(panelOwner),
      tabView: (props) => (
        <BrowserRuntimeContext.Provider value={runtime}>
          {renderBrowserPanelTab(props)}
        </BrowserRuntimeContext.Provider>
      ),
      tabs,
      isSynced: !!runner && snapshot.status === "ready" && engine !== null,
      startBlockedReason:
        blocked ?? browserStartBlockedReason(snapshot, tabs.length, runtime.bridge),
      openingTabIds,
      closingTabIds,
      openTab: (tabId, address) => openTab(tabId, address, owner),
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
    selected,
    runner,
    blocked,
    closeTab,
    closingTabIds,
    openTab,
    openingTabIds,
    owner,
    runtime,
    snapshot,
    tabs,
  ]);
};

const NO_TAB_IDS: ReadonlySet<string> = new Set();

/**
 * Why the Browser card cannot open a tab now. The engine matters only in Electron: web runner tabs
 * show their pages in iframes of this browser.
 */
const browserStartBlockedReason = (
  snapshot: BrowserTabsSnapshot,
  ownerTabCount: number,
  bridge: BrowserBridge,
): string | null => {
  const { engine } = snapshot;

  if (snapshot.status === "error") {
    return `Browser tabs are not available: ${snapshot.error ?? "the host did not answer."}`;
  }
  if (snapshot.status === "loading" || engine === null) {
    return "Browser tabs are loading.";
  }
  if (bridge.surface === "electron" && engine.kind !== "ready") {
    return browserEngineNotReadyMessage(engine);
  }
  if (ownerTabCount >= BROWSER_TAB_LIMIT) {
    return `Close a browser tab to open another. The limit is ${BROWSER_TAB_LIMIT} browser tabs.`;
  }
  return null;
};

/** Fills the browser tabs of session panels. */
const renderBrowserPanelTab: BrowserTabView = ({ tab, isShown, addressFocusRequest }) => (
  <BrowserTabContent tab={tab.tab} isShown={isShown} addressFocusRequest={addressFocusRequest} />
);
