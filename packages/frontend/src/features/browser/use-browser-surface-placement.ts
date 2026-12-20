import { useEffect, useState, useSyncExternalStore } from "react";
import { registerBrowserLayoutObserver } from "./browser-layout-tracker";
import type { BrowserSlot, BrowserSurfaceRegistry } from "./browser-surface-registry";

export type BrowserSurfacePlacement = {
  /** False while no shown panel holds the surface. */
  visible: boolean;
  left: number;
  top: number;
  width: number;
  height: number;
};

/** Size of a surface that no panel showed yet, so a page still has a normal viewport. */
const DEFAULT_SIZE = { width: 1280, height: 800 };

/**
 * Follows the panel slot of a surface. Measures immediately and ticks on every animation frame
 * while a pointer drag, HTML5 drag, CSS transition, finite animation, scroll, resize, or ancestor
 * layout change is in progress, then stops polling once the slot settles so idle tabs spend zero CPU.
 * A hidden surface keeps its last box, so its page keeps its size.
 */
export const useBrowserSurfacePlacement = (
  slots: BrowserSurfaceRegistry<BrowserSlot>,
  key: string,
): BrowserSurfacePlacement => {
  useSyncExternalStore(slots.subscribe, slots.version);
  const slot = slots.get(key);
  const [placement, setPlacement] = useState<BrowserSurfacePlacement>({
    visible: false,
    left: 0,
    top: 0,
    ...DEFAULT_SIZE,
  });

  useEffect(() => {
    if (!slot?.visible) {
      setPlacement((current) => (current.visible ? { ...current, visible: false } : current));
      return;
    }
    let lastMeasured: BrowserSurfacePlacement | null = null;

    const measure = (): boolean => {
      const box = slot.element.getBoundingClientRect();
      let next: BrowserSurfacePlacement;
      // A slot with no box, such as inside a hidden ancestor, keeps the last page size.
      if (box.width <= 0 || box.height <= 0) {
        next = lastMeasured
          ? { ...lastMeasured, visible: false }
          : { visible: false, left: 0, top: 0, ...DEFAULT_SIZE };
        setPlacement((current) => (current.visible ? { ...current, visible: false } : current));
      } else {
        next = {
          visible: true,
          left: box.left,
          top: box.top,
          width: Math.round(box.width),
          height: Math.round(box.height),
        };
        setPlacement((current) => (samePlacement(current, next) ? current : next));
      }
      const changed = lastMeasured === null || !samePlacement(lastMeasured, next);
      lastMeasured = next;
      return changed;
    };

    const tracker = registerBrowserLayoutObserver(measure);
    measure();
    tracker.wake();

    let resizeObserver: ResizeObserver | null = null;
    const ResizeObserverCtor = globalThis.ResizeObserver;
    if (ResizeObserverCtor) {
      resizeObserver = new ResizeObserverCtor(tracker.wake);
      let current: Element | null = slot.element;
      while (current) {
        resizeObserver.observe(current);
        current = current.parentElement;
      }
    }

    let ancestorObserver: MutationObserver | null = null;
    const MutationObserverCtor = globalThis.MutationObserver;
    if (MutationObserverCtor) {
      ancestorObserver = new MutationObserverCtor(tracker.wake);
      let current: Element | null = slot.element;
      while (current) {
        ancestorObserver.observe(current, { attributes: true, childList: true });
        current = current.parentElement;
      }
    }

    return () => {
      resizeObserver?.disconnect();
      ancestorObserver?.disconnect();
      tracker.dispose();
    };
  }, [slot]);

  if (placement.visible && !slot?.visible) {
    return { ...placement, visible: false };
  }
  return placement;
};

const samePlacement = (a: BrowserSurfacePlacement, b: BrowserSurfacePlacement): boolean =>
  a.visible === b.visible &&
  a.left === b.left &&
  a.top === b.top &&
  a.width === b.width &&
  a.height === b.height;
