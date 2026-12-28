import { createContext, use, useContext, useEffectEvent, useLayoutEffect, useRef } from "react";

/** The kept view of the content. Its content turns active after the view shows. */
export const SessionViewContext = createContext<{
  id: string;
  isActive: boolean;
} | null>(null);

/** Whether the view is on screen. Only display decisions read it, so a switch renders little. */
export const SessionViewShownContext = createContext(true);

/**
 * Stable visibility event bus owned by each kept `SessionView`. Components that only need to
 * react to hide/show transitions (such as closing open popovers or restoring scroll position)
 * subscribe here instead of consuming `SessionViewShownContext`, avoiding re-renders on switch.
 */
export type SessionViewVisibilityBus = {
  isShown: () => boolean;
  /** Monotonic counter incremented each time the enclosing view transitions from shown to hidden. */
  hideVersion?: () => number;
  subscribeHide: (listener: () => void) => () => void;
  subscribeShow: (listener: () => void) => () => void;
};

export const SessionViewVisibilityBusContext = createContext<SessionViewVisibilityBus | null>(null);

export function useSessionViewActive(): boolean {
  return useContext(SessionViewContext)?.isActive ?? true;
}

export function useSessionViewShown(): boolean {
  return useContext(SessionViewShownContext);
}

const alwaysShown = (): boolean => true;
const alwaysHidden = (): boolean => false;

/** Reads whether the enclosing session view is currently shown without subscribing to re-renders. */
export function useSessionViewShownReader(): () => boolean {
  const bus = useContext(SessionViewVisibilityBusContext);
  if (bus !== null) return bus.isShown;
  return use(SessionViewShownContext) ? alwaysShown : alwaysHidden;
}

/**
 * Runs `onHide` when the session view leaves the screen or (by default) when the content unmounts
 * while shown. Pass `{ onUnmount: false }` for controlled overlay roots so remounting or
 * unmounting outside a session view hide does not fire `onOpenChange(false)`.
 */
export function useOnSessionViewHide(onHide: () => void, options?: { onUnmount?: boolean }): void {
  const onUnmount = options?.onUnmount ?? true;
  const bus = useContext(SessionViewVisibilityBusContext);
  // Standalone tests may render `SessionViewShownContext` without `SessionView`.
  const fallbackShown = bus === null ? use(SessionViewShownContext) : true;
  const previousFallbackShownRef = useRef(fallbackShown);
  const lastHideVersionRef = useRef<number | null>(null);
  const hide = useEffectEvent(onHide);
  useLayoutEffect(() => {
    if (bus !== null) {
      const currentHideVersion = bus.hideVersion?.() ?? 0;
      if (
        !onUnmount &&
        lastHideVersionRef.current !== null &&
        lastHideVersionRef.current !== currentHideVersion
      ) {
        hide();
      }
      lastHideVersionRef.current = currentHideVersion;
      const unsubscribe = bus.subscribeHide(() => {
        lastHideVersionRef.current = bus.hideVersion?.() ?? 0;
        hide();
      });
      return () => {
        unsubscribe();
        if (onUnmount && bus.isShown()) hide();
      };
    }
    if (!onUnmount) {
      const wasShown = previousFallbackShownRef.current;
      previousFallbackShownRef.current = fallbackShown;
      if (wasShown && !fallbackShown) hide();
      return;
    }
    if (!fallbackShown) return;
    return () => hide();
  }, [bus, fallbackShown, onUnmount]);
}

/**
 * Runs `onShow` synchronously before paint when a previously hidden kept session view becomes
 * shown again. Does not subscribe the caller to React re-renders.
 */
export function useOnSessionViewShow(onShow: () => void): void {
  const bus = useContext(SessionViewVisibilityBusContext);
  const show = useEffectEvent(onShow);
  useLayoutEffect(() => {
    if (bus === null) return;
    return bus.subscribeShow(() => show());
  }, [bus]);
}
