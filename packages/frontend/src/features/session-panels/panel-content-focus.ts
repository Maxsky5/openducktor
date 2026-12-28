import { useState, useSyncExternalStore } from "react";
import { createStore } from "zustand/vanilla";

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
  const store = createStore<PanelContentFocus | null>(() => null);
  let lastRequest = 0;
  return {
    request: (entryId) => {
      lastRequest += 1;
      store.setState({ entryId, request: lastRequest }, true);
    },
    done: () => store.setState(null, true),
    read: store.getState,
    subscribe: store.subscribe,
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
