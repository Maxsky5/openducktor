/** Quiet window (ms) after the last layout event or geometry change before stopping rAF ticks. */
const LAYOUT_SETTLE_MS = 250;

type LayoutMeasure = () => boolean;

const observers = new Set<LayoutMeasure>();
let frame = 0;
let pointerPressed = false;
let settlePending = false;
let settleUntilTimestamp: number | null = null;
let windowListeners: AbortController | null = null;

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
  if (frame === 0) {
    frame = requestAnimationFrame(tick);
  }
};

const tick = (timestamp: number): void => {
  frame = 0;
  let anyChanged = false;
  for (const measure of Array.from(observers)) {
    if (measure()) {
      anyChanged = true;
    }
  }
  // A measure can dispose the last observer.
  if (observers.size === 0) return;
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
  if (windowListeners) return;
  windowListeners = new AbortController();
  const { signal } = windowListeners;
  const captured = { capture: true, passive: true, signal };
  window.addEventListener("resize", wakeLayoutTracker, { passive: true, signal });
  window.addEventListener("scroll", wakeLayoutTracker, captured);
  window.addEventListener("pointerdown", handlePointerDown, captured);
  window.addEventListener("pointermove", handlePointerMove, captured);
  window.addEventListener("pointerup", handlePointerEnd, captured);
  window.addEventListener("pointercancel", handlePointerEnd, captured);
  window.addEventListener("blur", handlePointerEnd, { signal });
  window.addEventListener("dragover", wakeLayoutTracker, captured);
  window.addEventListener("drop", wakeLayoutTracker, captured);
  window.addEventListener("transitionrun", wakeLayoutTracker, captured);
  window.addEventListener("transitionstart", wakeLayoutTracker, captured);
  window.addEventListener("transitionend", wakeLayoutTracker, captured);
  window.addEventListener("transitioncancel", wakeLayoutTracker, captured);
  window.addEventListener("animationstart", wakeLayoutTracker, captured);
  window.addEventListener("animationend", wakeLayoutTracker, captured);
  window.addEventListener("animationcancel", wakeLayoutTracker, captured);
};

const detachWindowListeners = (): void => {
  windowListeners?.abort();
  windowListeners = null;
  pointerPressed = false;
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
