import { useSyncExternalStore } from "react";
import { registerBrowserLayoutObserver } from "./browser-layout-tracker";
import "./page-occluders.css";

/** One open host overlay, in viewport pixels. */
export type PageOccluderBox = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

/** A page box in the same pixels as `PageOccluderBox`. */
type PageBox = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

const OCCLUDER_SELECTOR = "[data-page-occluder]";
const NO_PAGE_OCCLUDERS: readonly PageOccluderBox[] = [];
const TRACKED_OCCLUDER_ATTRIBUTES = ["style", "class", "hidden", "data-state"];

let occluders: readonly PageOccluderBox[] = NO_PAGE_OCCLUDERS;
/** The overlay elements of the document. Only a change of the document can change them. */
let occluderElements: readonly Element[] = [];
const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;
let resizeObserver: ResizeObserver | null = null;
let elementAttributeObserver: MutationObserver | null = null;
let observedResizeElements = new Set<Element>();
let layoutTracker: { wake: () => void; dispose: () => void } | null = null;

const boxOf = (element: Element): PageOccluderBox => {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
};

const sameBoxes = (a: readonly PageOccluderBox[], b: readonly PageOccluderBox[]): boolean =>
  a.length === b.length &&
  a.every((box, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      box.left === other.left &&
      box.top === other.top &&
      box.right === other.right &&
      box.bottom === other.bottom
    );
  });

const readVisibleOccluderBoxes = (elements: readonly Element[]): readonly PageOccluderBox[] => {
  const next = elements
    .filter((element) => element.checkVisibility({ visibilityProperty: true }))
    .map(boxOf);
  return next.length === 0 ? NO_PAGE_OCCLUDERS : next;
};

const wakeOccluders = (): void => {
  if (occluderElements.length === 0) return;
  ensureLayoutTracker().wake();
};

const measureOccluders = (): boolean => {
  const next = readVisibleOccluderBoxes(occluderElements);
  const changed = !sameBoxes(occluders, next);
  if (changed) {
    occluders = next;
  }
  if (next.length === 0 && occluderElements.length === 0) {
    releaseLayoutTracker();
  }
  if (changed) {
    for (const listener of listeners) listener();
  }
  return changed;
};

const ensureLayoutTracker = (): { wake: () => void; dispose: () => void } => {
  if (!layoutTracker) {
    layoutTracker = registerBrowserLayoutObserver(measureOccluders);
  }
  return layoutTracker;
};

const releaseLayoutTracker = (): void => {
  if (!layoutTracker) return;
  layoutTracker.dispose();
  layoutTracker = null;
};

const syncElementObservers = (): void => {
  if (occluderElements.length === 0) {
    resizeObserver?.disconnect();
    resizeObserver = null;
    observedResizeElements.clear();
    elementAttributeObserver?.disconnect();
    elementAttributeObserver = null;
    releaseLayoutTracker();
    return;
  }

  const ResizeObserverCtor = globalThis.ResizeObserver;
  if (ResizeObserverCtor) {
    if (!resizeObserver) {
      resizeObserver = new ResizeObserverCtor(wakeOccluders);
    }
    const nextSet = new Set(occluderElements);
    for (const element of observedResizeElements) {
      if (!nextSet.has(element)) resizeObserver.unobserve(element);
    }
    for (const element of nextSet) {
      if (!observedResizeElements.has(element)) resizeObserver.observe(element);
    }
    observedResizeElements = nextSet;
  }

  // Watch style/class/visibility mutations on each open overlay and its ancestor wrappers
  // (such as Radix Popper transform wrappers) so non-resizing repositions and visibility toggles
  // wake measurement immediately.
  const MutationObserverCtor = globalThis.MutationObserver;
  if (MutationObserverCtor) {
    elementAttributeObserver?.disconnect();
    elementAttributeObserver = new MutationObserverCtor(wakeOccluders);
    const observedAncestors = new Set<Element>();
    for (const element of occluderElements) {
      let current: Element | null = element;
      while (current && current !== document.documentElement) {
        if (!observedAncestors.has(current)) {
          observedAncestors.add(current);
          elementAttributeObserver.observe(current, {
            attributes: true,
            attributeFilter: TRACKED_OCCLUDER_ATTRIBUTES,
          });
        }
        current = current.parentElement;
      }
    }
  }
};

/**
 * Reads the overlays again, such as when a browser surface that holds one shows or hides. A
 * surface that becomes visible again must let its overlay cover its page.
 */
export const refreshPageOccluders = (): void => {
  if (listeners.size === 0) return;
  refreshOccluders();
};

/** Finds the overlay elements again, after a change of the document, then measures them. */
const refreshOccluders = (): void => {
  occluderElements = Array.from(document.querySelectorAll(OCCLUDER_SELECTOR));
  syncElementObservers();
  measureOccluders();
  if (occluderElements.length > 0) {
    ensureLayoutTracker().wake();
  }
};

const containsOccluder = (node: Node): boolean =>
  node instanceof Element &&
  (node.matches(OCCLUDER_SELECTOR) || node.querySelector(OCCLUDER_SELECTOR) !== null);

/**
 * Most document changes cannot open or close an overlay. A chat that streams text, for example,
 * must not rescan the document. Only a matching attribute or a subtree that holds an overlay
 * does.
 */
const onMutations = (records: readonly MutationRecord[]): void => {
  for (const record of records) {
    if (record.type === "attributes") {
      refreshOccluders();
      return;
    }
    for (const node of record.addedNodes) {
      if (!containsOccluder(node)) continue;
      refreshOccluders();
      return;
    }
    for (const node of record.removedNodes) {
      if (!containsOccluder(node)) continue;
      refreshOccluders();
      return;
    }
  }
};

const startObserving = (): void => {
  if (observer !== null) return;
  observer = new MutationObserver(onMutations);
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["data-page-occluder"],
  });
  refreshOccluders();
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  startObserving();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      observer?.disconnect();
      observer = null;
      resizeObserver?.disconnect();
      resizeObserver = null;
      elementAttributeObserver?.disconnect();
      elementAttributeObserver = null;
      observedResizeElements.clear();
      releaseLayoutTracker();
      occluderElements = [];
      occluders = NO_PAGE_OCCLUDERS;
    }
  };
};

const subscribeNoop = (): (() => void) => () => {};
const getEmptyOccluders = (): readonly PageOccluderBox[] => NO_PAGE_OCCLUDERS;

/**
 * Reads the current overlay snapshot. On the first enabled render before `subscribe` attaches,
 * measures existing `[data-page-occluder]` elements synchronously so child effects never place a
 * native browser view over an already-open overlay on frame 1.
 */
const getEnabledOccluders = (): readonly PageOccluderBox[] => {
  if (observer === null) {
    const current = readVisibleOccluderBoxes(
      Array.from(document.querySelectorAll(OCCLUDER_SELECTOR)),
    );
    if (!sameBoxes(occluders, current)) {
      occluders = current;
    }
  }
  return occluders;
};

/** True when an overlay covers some part of the page box, so the page must give it its place. */
export const pageIsOccluded = (
  openOccluders: readonly PageOccluderBox[],
  page: PageBox,
): boolean => {
  const right = page.left + page.width;
  const bottom = page.top + page.height;
  return openOccluders.some(
    (box) => box.left < right && page.left < box.right && box.top < bottom && page.top < box.bottom,
  );
};

/** The open host overlays. A native page view shows only where no overlay covers it. */
export const usePageOccluders = (enabled = true): readonly PageOccluderBox[] =>
  useSyncExternalStore(
    enabled ? subscribe : subscribeNoop,
    enabled ? getEnabledOccluders : getEmptyOccluders,
    getEmptyOccluders,
  );

const HOLD_ATTRIBUTE = "data-page-occluders-held";
let holds = 0;

/**
 * Keeps every overlay transparent, with its opening animation paused, until the returned function
 * runs. A page surface holds the overlays from the start of a cover until the host hid the live
 * page, so an overlay never shows behind a native page. A held overlay still covers its page.
 */
export const holdPageOccluders = (): (() => void) => {
  holds += 1;
  document.documentElement.setAttribute(HOLD_ATTRIBUTE, "");
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    if (holds === 0) document.documentElement.removeAttribute(HOLD_ATTRIBUTE);
  };
};
