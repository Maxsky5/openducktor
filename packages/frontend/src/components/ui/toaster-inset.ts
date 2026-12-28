import { useSyncExternalStore } from "react";
import { createListeners } from "@openducktor/frontend-core/lib/listeners";

/** Heights of the elements at the screen bottom that toasts must not cover. */
const insets = new Map<symbol, number>();
const listeners = createListeners();

const bottomInset = (): number => Math.max(0, ...insets.values());

/**
 * Keeps toasts above an element that touches the screen bottom until the returned cleanup runs. It
 * has the shape of a React ref callback.
 */
export const reserveToasterInset = (element: HTMLElement | null): (() => void) | undefined => {
  // React 19 does not call a ref callback with null when the callback returns a cleanup.
  if (element === null) return;
  const key = Symbol("toaster-inset");
  const measure = (): void => {
    insets.set(key, element.offsetHeight);
    listeners.notify();
  };
  const observer = new ResizeObserver(measure);
  observer.observe(element);
  measure();
  return () => {
    observer.disconnect();
    insets.delete(key);
    listeners.notify();
  };
};

/** The height that toasts must leave free at the bottom of the screen. */
export const useToasterBottomInset = (): number =>
  useSyncExternalStore(listeners.subscribe, bottomInset);
