import { browserTabOwnerKey } from "@openducktor/contracts";
import type { BrowserTabsStore } from "@openducktor/frontend-core/browser/browser-tabs-store";
import { withId, withoutId } from "./tab-id-set";

/**
 * The browser tabs that this client asked to open and that the host has not listed yet. All views
 * of an owner share them, so every view keeps a new browser tab in its layout. A tab leaves the set
 * when the host lists it, when it closes before the list shows it, or when the open fails.
 */
export const createBrowserOpeningTabs = (store: Pick<BrowserTabsStore, "onChange">) => {
  const empty: ReadonlySet<string> = new Set();
  /** One set for each owner. A change replaces the set of its owner. */
  const idsByOwner = new Map<string, ReadonlySet<string>>();
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const listener of listeners) listener();
  };
  const ids = (ownerKey: string): ReadonlySet<string> => idsByOwner.get(ownerKey) ?? empty;
  const set = (ownerKey: string, next: ReadonlySet<string>): void => {
    if (next.size === 0) idsByOwner.delete(ownerKey);
    else idsByOwner.set(ownerKey, next);
    emit();
  };
  const remove = (ownerKey: string, tabId: string): void => {
    const current = idsByOwner.get(ownerKey);
    if (!current?.has(tabId)) return;
    set(ownerKey, withoutId(current, tabId));
  };
  store.onChange((change) => {
    if (change.kind === "tab_added") remove(browserTabOwnerKey(change.tab.owner), change.tab.tabId);
    if (change.kind === "tab_closed") remove(browserTabOwnerKey(change.owner), change.tabId);
  });
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ids,
    add(ownerKey: string, tabId: string): void {
      const current = ids(ownerKey);
      if (current.has(tabId)) return;
      set(ownerKey, withId(current, tabId));
    },
    remove,
  };
};

export type BrowserOpeningTabs = ReturnType<typeof createBrowserOpeningTabs>;
