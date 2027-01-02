import { useSyncExternalStore } from "react";
import type { ElectronPagePan, ElectronPageViewBridge } from "@/lib/shell-bridge";
import { reportBrowserFailure } from "./browser-page-replacement";

/** The page point at the top-left corner of the page area. */
export type BrowserPagePan = { readonly x: number; readonly y: number };

const NO_PAN: BrowserPagePan = { x: 0, y: 0 };

/**
 * The pan of each page that this window shows. The host owns the pan and sends it in
 * device-independent pixels of the window when a page shows and after each change, so this store
 * only keeps the last value of each tab. Its readers get CSS px of this window: a zoom change of
 * the window leaves the pan in DIP as it was, so `useBrowserPagePan` divides by the zoom.
 */
export const createBrowserPagePans = (
  bridge: Pick<ElectronPageViewBridge, "subscribePan" | "setPan" | "zoomFactor">,
) => {
  const pans = new Map<string, BrowserPagePan>();
  const listeners = new Set<() => void>();
  const receive = ({ tabId, x, y }: ElectronPagePan): void => {
    pans.set(tabId, { x, y });
    for (const listener of Array.from(listeners)) listener();
  };
  return {
    /** Listens to the host until the returned function runs. */
    start: (): (() => void) => bridge.subscribePan(receive),
    /** The last pan of a tab, in DIP of the window. */
    get: (tabId: string): BrowserPagePan => pans.get(tabId) ?? NO_PAN,
    /** The zoom factor of this window: its CSS px times the zoom are DIP. */
    zoomFactor: (): number => bridge.zoomFactor(),
    /** Asks the host to pan a page, in CSS px of this window. The host keeps it inside the page. */
    panTo: (tabId: string, pan: BrowserPagePan): void => {
      void bridge.setPan({ tabId, ...pan }).catch(reportBrowserFailure("Could not pan the page"));
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};

export type BrowserPagePans = ReturnType<typeof createBrowserPagePans>;

/** The pan of a tab in CSS px of this window. */
export const useBrowserPagePan = (pans: BrowserPagePans, tabId: string): BrowserPagePan => {
  const pan = useSyncExternalStore(pans.subscribe, () => pans.get(tabId));
  const zoomFactor = pans.zoomFactor();
  return { x: pan.x / zoomFactor, y: pan.y / zoomFactor };
};
