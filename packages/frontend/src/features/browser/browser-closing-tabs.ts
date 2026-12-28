import type { BrowserTabsStore } from "@openducktor/frontend-core/browser/browser-tabs-store";
import { withId, withoutId } from "./tab-id-set";
import { createStore } from "zustand/vanilla";

/**
 * The browser tabs that this client asked the host to close. All views of the app share them, so
 * every view of a task hides a closing tab. A tab leaves the set when the host list removes it, or
 * when its close fails.
 */
export const createBrowserClosingTabs = (store: Pick<BrowserTabsStore, "onChange">) => {
  const closing = createStore<ReadonlySet<string>>(() => new Set());
  const remove = (tabId: string): void => {
    const ids = closing.getState();
    if (ids.has(tabId)) closing.setState(withoutId(ids, tabId), true);
  };
  store.onChange((change) => {
    if (change.kind === "tab_closed") remove(change.tabId);
  });
  return {
    subscribe: closing.subscribe,
    ids: closing.getState,
    add(tabId: string): void {
      const ids = closing.getState();
      if (!ids.has(tabId)) closing.setState(withId(ids, tabId), true);
    },
    remove,
  };
};

export type BrowserClosingTabs = ReturnType<typeof createBrowserClosingTabs>;
