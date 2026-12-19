/** Quiet window (ms) after the last layout event or geometry change before stopping rAF ticks. */
const LAYOUT_SETTLE_MS = 250;

type LayoutMeasure = () => boolean;

const observers = new Set<LayoutMeasure>();
let frame = 0;
let pointerPressed = false;
let settlePending = false;
let settleUntilTimestamp: number | null = null;
let listenersAttached = false;

const hasActiveFiniteAnimation = (): boolean => {
  const getAnimations = document.getAnimations?.bind(document);
  if (!getAnimations) return false;
  for (const animation of getAnimations()) {
    if (animation.playState !== "running") continue;
    const iterations = animation.effect?.getTiming().iterations;
    if (iterations !== Infinity) return true;
  }
  return false;
};

const scheduleFrame = (): void => {
  if (observers.size === 0) {
    settlePending = false;
    settleUntilTimestamp = null;
    if (frame !== 0) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    return;
  }
  if (frame === 0) {
    frame = requestAnimationFrame(tick);
  }
};

const tick = (timestamp: number): void => {
  frame = 0;
  if (observers.size === 0) {
    settlePending = false;
    settleUntilTimestamp = null;
    return;
  }
  let anyChanged = false;
  for (const measure of Array.from(observers)) {
    if (measure()) {
      anyChanged = true;
    }
  }
  if (observers.size === 0) {
    settlePending = false;
    settleUntilTimestamp = null;
    return;
  }
  if (anyChanged || settlePending) {
    settleUntilTimestamp = timestamp + LAYOUT_SETTLE_MS;
    settlePending = false;
    scheduleFrame();
    return;
  }
  if (
    pointerPressed ||
    (settleUntilTimestamp !== null && timestamp < settleUntilTimestamp) ||
    hasActiveFiniteAnimation()
  ) {
    scheduleFrame();
  }
};

const wakeLayoutTracker = (): void => {
  if (observers.size === 0) return;
  settlePending = true;
  scheduleFrame();
};

const handlePointerDown = (): void => {
  pointerPressed = true;
  wakeLayoutTracker();
};

const handlePointerEnd = (): void => {
  if (!pointerPressed) return;
  pointerPressed = false;
  wakeLayoutTracker();
};

const handlePointerMove = (event: PointerEvent): void => {
  if (event.buttons !== 0) {
    pointerPressed = true;
    wakeLayoutTracker();
  } else if (pointerPressed) {
    pointerPressed = false;
    wakeLayoutTracker();
  }
};

const attachWindowListeners = (): void => {
  if (listenersAttached) return;
  listenersAttached = true;
  window.addEventListener("resize", wakeLayoutTracker, { passive: true });
  window.addEventListener("scroll", wakeLayoutTracker, { capture: true, passive: true });
  window.addEventListener("pointerdown", handlePointerDown, { capture: true, passive: true });
  window.addEventListener("pointermove", handlePointerMove, { capture: true, passive: true });
  window.addEventListener("pointerup", handlePointerEnd, { capture: true, passive: true });
  window.addEventListener("pointercancel", handlePointerEnd, { capture: true, passive: true });
  window.addEventListener("blur", handlePointerEnd);
  window.addEventListener("dragover", wakeLayoutTracker, { capture: true, passive: true });
  window.addEventListener("drop", wakeLayoutTracker, { capture: true, passive: true });
  window.addEventListener("transitionrun", wakeLayoutTracker, { capture: true, passive: true });
  window.addEventListener("transitionstart", wakeLayoutTracker, { capture: true, passive: true });
  window.addEventListener("transitionend", wakeLayoutTracker, { capture: true, passive: true });
  window.addEventListener("transitioncancel", wakeLayoutTracker, { capture: true, passive: true });
  window.addEventListener("animationstart", wakeLayoutTracker, { capture: true, passive: true });
  window.addEventListener("animationend", wakeLayoutTracker, { capture: true, passive: true });
  window.addEventListener("animationcancel", wakeLayoutTracker, { capture: true, passive: true });
};

const detachWindowListeners = (): void => {
  if (!listenersAttached) return;
  listenersAttached = false;
  pointerPressed = false;
  window.removeEventListener("resize", wakeLayoutTracker);
  window.removeEventListener("scroll", wakeLayoutTracker, { capture: true });
  window.removeEventListener("pointerdown", handlePointerDown, { capture: true });
  window.removeEventListener("pointermove", handlePointerMove, { capture: true });
  window.removeEventListener("pointerup", handlePointerEnd, { capture: true });
  window.removeEventListener("pointercancel", handlePointerEnd, { capture: true });
  window.removeEventListener("blur", handlePointerEnd);
  window.removeEventListener("dragover", wakeLayoutTracker, { capture: true });
  window.removeEventListener("drop", wakeLayoutTracker, { capture: true });
  window.removeEventListener("transitionrun", wakeLayoutTracker, { capture: true });
  window.removeEventListener("transitionstart", wakeLayoutTracker, { capture: true });
  window.removeEventListener("transitionend", wakeLayoutTracker, { capture: true });
  window.removeEventListener("transitioncancel", wakeLayoutTracker, { capture: true });
  window.removeEventListener("animationstart", wakeLayoutTracker, { capture: true });
  window.removeEventListener("animationend", wakeLayoutTracker, { capture: true });
  window.removeEventListener("animationcancel", wakeLayoutTracker, { capture: true });
};

export type BrowserLayoutObserverHandle = {
  wake: () => void;
  dispose: () => void;
};

/**
 * Registers a layout geometry reader with the shared window activity tracker.
 * `measure` runs on every animation frame during pointer drags, HTML5 drags, scrolls, resizes,
 * CSS transitions, finite animations, or explicit `wake()` signals, and stops once geometry stays
 * stationary for `LAYOUT_SETTLE_MS`.
 */
export const registerBrowserLayoutObserver = (
  measure: LayoutMeasure,
): BrowserLayoutObserverHandle => {
  observers.add(measure);
  attachWindowListeners();
  return {
    wake: wakeLayoutTracker,
    dispose: () => {
      observers.delete(measure);
      if (observers.size === 0) {
        detachWindowListeners();
        settlePending = false;
        settleUntilTimestamp = null;
        if (frame !== 0) {
          cancelAnimationFrame(frame);
          frame = 0;
        }
      }
    },
  };
};
