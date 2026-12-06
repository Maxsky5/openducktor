import { useState, useSyncExternalStore } from "react";

/**
 * A request to move keyboard focus into the content of a tab, such as the editor of a file tab or
 * the search field of a New tab. Each request has a new number.
 */
type PanelContentFocus = { entryId: string; request: number };

/**
 * The one tab content that waits for keyboard focus. Only the tab contents read it, so a request
 * and its end render them and not the whole page.
 */
export type PanelContentFocusStore = {
  request: (entryId: string) => void;
  /** The content calls it when it has the focus. */
  done: () => void;
  read: () => PanelContentFocus | null;
  subscribe: (listener: () => void) => () => void;
};

export const createPanelContentFocusStore = (): PanelContentFocusStore => {
  let focus: PanelContentFocus | null = null;
  let lastRequest = 0;
  const listeners = new Set<() => void>();
  const set = (next: PanelContentFocus | null): void => {
    focus = next;
    for (const listener of listeners) listener();
  };
  return {
    request: (entryId) => {
      lastRequest += 1;
      set({ entryId, request: lastRequest });
    },
    done: () => {
      if (focus !== null) set(null);
    },
    read: () => focus,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

/** The focus store of the panels of a page. */
export const usePanelContentFocus = (): PanelContentFocusStore => {
  const [store] = useState(createPanelContentFocusStore);
  return store;
};

/** The focus request number of a tab, or zero when the request is for another tab. */
export const useContentFocusRequest = (
  store: PanelContentFocusStore,
  entryId: string | null,
): number => {
  const read = (): number => {
    const focus = store.read();
    return focus !== null && focus.entryId === entryId ? focus.request : 0;
  };
  return useSyncExternalStore(store.subscribe, read, read);
};
