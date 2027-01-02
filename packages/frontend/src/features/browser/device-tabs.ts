import {
  type BrowserNavigation,
  type BrowserTabOwner,
  browserTabOwnerKey,
  type BrowserTabSummary,
} from "@openducktor/contracts";
import { createListeners } from "@openducktor/frontend-core/lib/listeners";
import { createContext, useContext, useSyncExternalStore } from "react";
import type { DevicePagesBridge } from "@/lib/shell-bridge";
import { createBrowserPagePans } from "./browser-page-pans";

type DeviceTabSpec = { tabId: string; runnerId: string; owner: BrowserTabOwner; url: string };

const NO_TABS: ReadonlyMap<string, BrowserTabSummary> = new Map();

/**
 * The tabs that show a dev page of another runner. This computer renders the page, so it runs at
 * full speed. Only this window knows these tabs: no agent can use them, and a reload ends them.
 */
export const createDeviceTabs = (bridge: DevicePagesBridge) => {
  let tabs = NO_TABS;
  const listeners = createListeners();
  const change = (edit: (next: Map<string, BrowserTabSummary>) => void): void => {
    const next = new Map(tabs);
    edit(next);
    tabs = next;
    listeners.notify();
  };
  const remove = (tabId: string): void => {
    if (tabs.has(tabId)) change((next) => next.delete(tabId));
  };
  const close = async (tabId: string): Promise<void> => {
    // The surface of the tab goes first, so it never asks to place a page that ended.
    remove(tabId);
    await bridge.close(tabId);
  };
  const pans = createBrowserPagePans(bridge.view);

  return {
    view: bridge.view,
    pans,
    subscribe: listeners.subscribe,
    tabs: () => tabs,
    /** Listens to the pages until the returned function runs. `onPage` gets each page change. */
    start(onPage: (tab: BrowserTabSummary) => void): () => void {
      const stopPans = pans.start();
      const stopPages = bridge.subscribe(({ tabId, page }) => {
        const tab = tabs.get(tabId);
        if (!tab) return;
        if (page === null) return remove(tabId);
        const updated = { ...tab, ...page, revision: tab.revision + 1 };
        change((next) => next.set(tabId, updated));
        onPage(updated);
      });
      return () => {
        stopPans();
        stopPages();
      };
    },
    /**
     * Shows the tab at once, while `open` starts its page. The tab is live when its page can show. A
     * failure removes the tab.
     */
    async open({ url, ...tab }: DeviceTabSpec, open: () => Promise<void>): Promise<void> {
      change((next) =>
        next.set(tab.tabId, {
          ...tab,
          url,
          revision: 1,
          createdBy: "user",
          shared: false,
          openerTabId: null,
          surface: "panel",
          page: "host",
          started: true,
          live: false,
          title: null,
          favicon: null,
          loading: true,
          canGoBack: false,
          canGoForward: false,
          error: null,
          prompts: [],
          downloads: [],
          agentActive: false,
          viewport: null,
        }),
      );
      try {
        await open();
        const opened = tabs.get(tab.tabId);
        if (opened) change((next) => next.set(tab.tabId, { ...opened, live: true }));
      } catch (cause) {
        remove(tab.tabId);
        throw cause;
      }
    },
    navigate: (tabId: string, navigation: BrowserNavigation) => bridge.navigate(tabId, navigation),
    close,
    /** Closes the tabs of an owner that went away. */
    async closeOwner(owner: BrowserTabOwner): Promise<void> {
      const key = browserTabOwnerKey(owner);
      const owned = [...tabs.values()].filter((tab) => browserTabOwnerKey(tab.owner) === key);
      await Promise.all(owned.map((tab) => close(tab.tabId)));
    },
  };
};

export type DeviceTabs = ReturnType<typeof createDeviceTabs>;

/** The device tabs of this window, or null when this app cannot render pages of other runners. */
export const DeviceTabsContext = createContext<DeviceTabs | null>(null);
export const useDeviceTabs = (): DeviceTabs | null => useContext(DeviceTabsContext);

const noSubscription = () => () => {};
const noTabs = () => NO_TABS;
export const useDeviceTabList = (deviceTabs: DeviceTabs | null) =>
  useSyncExternalStore(deviceTabs?.subscribe ?? noSubscription, deviceTabs?.tabs ?? noTabs);
