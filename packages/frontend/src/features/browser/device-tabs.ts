import {
  type BrowserNavigation,
  type BrowserTabOwner,
  browserTabOwnerKey,
  type BrowserTabSummary,
  type DevicePage,
  type RunnerSummary,
} from "@openducktor/contracts";
import { createListeners } from "@openducktor/frontend-core/lib/listeners";
import { sameItems } from "@openducktor/frontend-core/lib/same-items";
import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import type { ShellBridge } from "@/lib/shell-bridge";
import { reportBrowserFailure } from "./report-browser-failure";
import { createBrowserPagePans } from "./browser-page-pans";

type DeviceTabListener = {
  onPage(tab: BrowserTabSummary): void;
  /** False when the owner has no room for another tab. The listener then tells the user. */
  allowsPopup(opener: BrowserTabSummary): boolean;
  /** A page opened this tab, which is in the list now. */
  onPopup(tab: BrowserTabSummary): void;
};

const NO_TABS: ReadonlyMap<string, BrowserTabSummary> = new Map();
const NO_OWNED_TABS: readonly BrowserTabSummary[] = [];

const newTab = (
  identity: Pick<BrowserTabSummary, "tabId" | "runnerId" | "owner">,
  page: Pick<DevicePage, "url"> & Partial<DevicePage>,
): BrowserTabSummary => ({
  ...identity,
  title: null,
  loading: true,
  canGoBack: false,
  canGoForward: false,
  error: null,
  ...page,
  revision: 1,
  createdBy: "user",
  shared: false,
  openerTabId: null,
  surface: "panel",
  page: "host",
  started: true,
  live: false,
  favicon: null,
  prompts: [],
  downloads: [],
  agentActive: false,
  viewport: null,
});

/**
 * The tabs that show a dev page of another runner. This computer renders the page, so it runs at
 * full speed. Only this window knows these tabs: no agent can use them, and a reload ends them.
 */
export const createDeviceTabs = (
  bridge: NonNullable<ShellBridge["devicePages"]>,
  serverId: string,
) => {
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
  // A device page always fills its area, so it never pans and the store needs no `start`.
  const pans = createBrowserPagePans(bridge.view);
  const ownedTabs = new Map<string, readonly BrowserTabSummary[]>();

  return {
    view: bridge.view,
    pans,
    subscribe: listeners.subscribe,
    tabs: () => tabs,
    /** The tabs of one owner. The list stays the same while only other owners change. */
    tabsOf(runnerId: string, ownerKey: string): readonly BrowserTabSummary[] {
      const key = `${runnerId}:${ownerKey}`;
      const next = [...tabs.values()].filter(
        (tab) => tab.runnerId === runnerId && browserTabOwnerKey(tab.owner) === ownerKey,
      );
      if (next.length === 0) {
        ownedTabs.delete(key);
        return NO_OWNED_TABS;
      }
      const known = ownedTabs.get(key);
      if (known && sameItems(known, next)) return known;
      ownedTabs.set(key, next);
      return next;
    },
    /** Listens to the pages until the returned function runs. */
    start(listener: DeviceTabListener): () => void {
      return bridge.subscribe(({ tabId, page, openerTabId }) => {
        if (page && openerTabId) {
          const opener = tabs.get(openerTabId);
          if (!opener || !listener.allowsPopup(opener)) {
            void bridge.close(tabId).catch(reportBrowserFailure("Could not close the new tab"));
            return;
          }
          const { runnerId, owner } = opener;
          const popup = { ...newTab({ tabId, runnerId, owner }, page), openerTabId, live: true };
          change((next) => next.set(tabId, popup));
          listener.onPopup(popup);
          return;
        }
        const tab = tabs.get(tabId);
        if (!tab) return;
        if (page === null) return remove(tabId);
        const updated = { ...tab, ...page };
        change((next) => next.set(tabId, updated));
        listener.onPage(updated);
      });
    },
    /**
     * Opens a loopback page of the runner. The tab shows at once, and it is live when its page can
     * show. A failure removes the tab.
     */
    async open(tabId: string, owner: BrowserTabOwner, runner: RunnerSummary, url: string) {
      // A double click on a page of the launcher opens the same tab twice.
      if (tabs.has(tabId)) return;
      const { runnerId, displayName } = runner;
      const { workspaceId } = owner;
      change((next) => next.set(tabId, newTab({ tabId, runnerId, owner }, { url })));
      try {
        await bridge.open(tabId, { serverId, workspaceId, runnerId, runnerName: displayName, url });
        const opened = tabs.get(tabId);
        if (opened) change((next) => next.set(tabId, { ...opened, live: true }));
      } catch (cause) {
        remove(tabId);
        throw cause;
      }
    },
    navigate: (tabId: string, navigation: BrowserNavigation) => bridge.navigate(tabId, navigation),
    close,
    /** Closes the tabs whose owner matches, such as a removed task. */
    async closeOwned(matches: (owner: BrowserTabOwner) => boolean): Promise<void> {
      const owned = [...tabs.values()].filter((tab) => matches(tab.owner));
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

export const useOwnedDeviceTabs = (
  deviceTabs: DeviceTabs | null,
  runnerId: string | undefined,
  ownerKey: string | null,
): readonly BrowserTabSummary[] => {
  const read = useCallback(
    () =>
      deviceTabs && runnerId && ownerKey ? deviceTabs.tabsOf(runnerId, ownerKey) : NO_OWNED_TABS,
    [deviceTabs, runnerId, ownerKey],
  );
  return useSyncExternalStore(deviceTabs?.subscribe ?? noSubscription, read);
};
