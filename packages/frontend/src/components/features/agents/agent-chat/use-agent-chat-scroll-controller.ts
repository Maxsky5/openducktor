import type { RefObject } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  useOnSessionViewShow,
  useSessionViewShownReader,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { REVEAL_ELEMENT_EVENT } from "@/lib/reveal-element";
import { CHAT_SCROLL_EDGE_THRESHOLD_PX } from "./agent-chat-window-shared";

export type AgentChatScrollUnpinReason = "user" | "programmatic";

type UseAgentChatScrollControllerInput = {
  messagesContainerRef: RefObject<HTMLDivElement | null>;
  messagesContentRef: RefObject<HTMLDivElement | null>;
  pinnedRef: RefObject<boolean>;
  // Only the latest row window contains the transcript end, so only it can stay pinned.
  canPin: boolean;
  onUnpin?: ((reason: AgentChatScrollUnpinReason) => void) | undefined;
  onPin?: (() => void) | undefined;
  onPinnedResize?: (() => void) | undefined;
};

type UseAgentChatScrollControllerResult = {
  isNearBottom: boolean;
  isNearTop: boolean;
  pin: () => void;
  unpin: () => void;
  syncScrollPosition: () => void;
  scrollByWheel: (event: WheelEvent) => void;
};

type EdgeState = { nearBottom: boolean; nearTop: boolean };

const SCROLL_UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);

const isScrollUpKey = (event: KeyboardEvent): boolean =>
  SCROLL_UP_KEYS.has(event.key) || (event.key === " " && event.shiftKey);

const isEditableTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.matches("input, textarea, select"));

// A mostly vertical wheel toward the top. A sideways swipe does not count.
const isUpwardWheel = (event: WheelEvent): boolean =>
  event.deltaY < 0 && Math.abs(event.deltaY) >= Math.abs(event.deltaX);

// Firefox reports mouse wheel steps in lines, or in pages when the system scrolls a screen per step.
const WHEEL_LINE_HEIGHT_PX = 16;

const readWheelDeltaYPx = (event: WheelEvent, pageHeightPx: number): number => {
  switch (event.deltaMode) {
    case WheelEvent.DOM_DELTA_LINE:
      return event.deltaY * WHEEL_LINE_HEIGHT_PX;
    case WheelEvent.DOM_DELTA_PAGE:
      return event.deltaY * pageHeightPx;
    default:
      return event.deltaY;
  }
};

const canScroll = (container: HTMLElement): boolean =>
  container.scrollHeight - container.clientHeight > 1;

const distanceFromBottom = (container: HTMLElement): number =>
  container.scrollHeight - container.clientHeight - container.scrollTop;

const isAtBottom = (container: HTMLElement): boolean =>
  !canScroll(container) || distanceFromBottom(container) < CHAT_SCROLL_EDGE_THRESHOLD_PX;

const hasVisibleEmbeddedIframe = (container: HTMLElement): boolean => {
  const iframes = container.getElementsByTagName("iframe");
  if (iframes.length === 0) {
    return false;
  }
  const containerRect = container.getBoundingClientRect();
  for (const iframe of iframes) {
    const rect = iframe.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom > containerRect.top && rect.top < containerRect.bottom) {
      return true;
    }
  }
  return false;
};

// An inner scroll container, such as a diff viewer, takes an upward scroll until it reaches its top.
const hasInnerScrollAbove = (target: EventTarget | null, container: HTMLElement): boolean => {
  for (
    let element = target instanceof Element ? target : null;
    element && element !== container;
    element = element.parentElement
  ) {
    if (element.scrollTop > 0) {
      return true;
    }
  }
  return false;
};

/**
 * Keeps a pinned transcript at its bottom edge.
 *
 * - Only user input unpins: an upward wheel, a scroll-up key, an upward pointer or touch drag,
 *   or keyboard focus that scrolls up to an element. A request to reveal an element also unpins.
 * - The user pins again by scrolling down to the bottom edge, or the caller pins explicitly.
 *   A transcript that stops overflowing pins again, because no scroll can reach its bottom edge.
 * - While pinned, every size change of the viewport or the content scrolls back to the bottom.
 *   Any other scroll that leaves the bottom, such as a browser scroll restoration, is reverted.
 */
export function useAgentChatScrollController({
  messagesContainerRef,
  messagesContentRef,
  pinnedRef,
  canPin,
  onUnpin,
  onPin,
  onPinnedResize,
}: UseAgentChatScrollControllerInput): UseAgentChatScrollControllerResult {
  const isViewShown = useSessionViewShownReader();
  const canPinRef = useRef(canPin);
  const onUnpinRef = useRef(onUnpin);
  const onPinRef = useRef(onPin);
  const onPinnedResizeRef = useRef(onPinnedResize);
  const isPointerPressedRef = useRef(false);
  const lastPointerDownTargetRef = useRef<EventTarget | null>(null);
  const lastScrollTopRef = useRef(0);
  const wasScrollableRef = useRef(false);
  const lastScrollHeightRef = useRef(0);
  const lastClientHeightRef = useRef(0);
  const edgesRef = useRef<EdgeState>({ nearBottom: true, nearTop: true });
  const [edges, setEdges] = useState(edgesRef.current);

  // The caller runs its scroll effects after this one, so they use the committed row window.
  useLayoutEffect(() => {
    canPinRef.current = canPin;
    onUnpinRef.current = onUnpin;
    onPinRef.current = onPin;
    onPinnedResizeRef.current = onPinnedResize;
  }, [canPin, onPin, onPinnedResize, onUnpin]);

  const refreshEdges = useCallback(() => {
    const container = messagesContainerRef.current;
    if (!container) {
      return;
    }

    const nearBottom = isAtBottom(container);
    const nearTop = container.scrollTop <= CHAT_SCROLL_EDGE_THRESHOLD_PX;
    if (edgesRef.current.nearBottom === nearBottom && edgesRef.current.nearTop === nearTop) {
      return;
    }

    edgesRef.current = { nearBottom, nearTop };
    setEdges(edgesRef.current);
  }, [messagesContainerRef]);

  const setPinned = useCallback(
    (pinned: boolean, reason: AgentChatScrollUnpinReason = "programmatic") => {
      const wasPinned = pinnedRef.current;
      pinnedRef.current = pinned;
      if (wasPinned && !pinned) {
        onUnpinRef.current?.(reason);
      } else if (!wasPinned && pinned) {
        onPinRef.current?.();
      }
      const container = messagesContainerRef.current;
      if (container) {
        // Scroll anchoring keeps the reading position, which only an unpinned transcript needs.
        container.style.overflowAnchor = pinned ? "none" : "auto";
      }
    },
    [messagesContainerRef, pinnedRef],
  );

  const syncScrollPosition = useCallback(() => {
    const container = messagesContainerRef.current;
    if (!container || !isViewShown()) {
      return;
    }

    const scrollable = canScroll(container);
    if (canPinRef.current) {
      if (!pinnedRef.current && !scrollable && wasScrollableRef.current) {
        setPinned(true);
      }
      // A step of one pixel counts too, so a smooth resize of the composer ends without a tick.
      if (pinnedRef.current && distanceFromBottom(container) >= 1) {
        container.scrollTop = container.scrollHeight;
      }
    }
    wasScrollableRef.current = scrollable;
    lastScrollTopRef.current = container.scrollTop;
    lastScrollHeightRef.current = container.scrollHeight;
    lastClientHeightRef.current = container.clientHeight;
    refreshEdges();
  }, [isViewShown, messagesContainerRef, pinnedRef, refreshEdges, setPinned]);

  // Setting `display: none` on a kept session view resets `scrollTop` to 0 in Chromium.
  // Restore the saved scroll offset synchronously before paint when the view returns.
  useOnSessionViewShow(() => {
    const container = messagesContainerRef.current;
    if (!container) return;
    if (pinnedRef.current && canPinRef.current) {
      container.scrollTop = container.scrollHeight;
      lastScrollTopRef.current = container.scrollTop;
    } else if (lastScrollTopRef.current > 0) {
      container.scrollTop = lastScrollTopRef.current;
    }
    refreshEdges();
  });

  const pin = useCallback(() => {
    setPinned(true);
    syncScrollPosition();
  }, [setPinned, syncScrollPosition]);

  const unpin = useCallback(() => {
    setPinned(false);
  }, [setPinned]);

  // A wheel over a control outside the transcript, such as the conversation minimap, scrolls it
  // with the same pin rule as a wheel over the transcript. The scroll event pins at the bottom.
  // Ctrl + wheel and a trackpad pinch zoom the page, so they do not scroll, as over the transcript.
  const scrollByWheel = useCallback(
    (event: WheelEvent) => {
      const container = messagesContainerRef.current;
      if (!container || event.ctrlKey) {
        return;
      }
      if (isUpwardWheel(event) && pinnedRef.current && canScroll(container)) {
        setPinned(false, "user");
      }
      container.scrollTop += readWheelDeltaYPx(event, container.clientHeight);
    },
    [messagesContainerRef, pinnedRef, setPinned],
  );

  useEffect(() => {
    const container = messagesContainerRef.current;
    const content = messagesContentRef.current;
    if (!container || !content) {
      return;
    }

    const ownerDocument = container.ownerDocument;

    // A clamp after the content gets smaller also moves the position up, but it stays at the bottom.
    const hasMovedUpFromBottom = () =>
      container.scrollTop < lastScrollTopRef.current && distanceFromBottom(container) > 1;

    const unpinForUserScroll = (scrollTarget: EventTarget | null) => {
      if (
        pinnedRef.current &&
        canScroll(container) &&
        !hasInnerScrollAbove(scrollTarget, container)
      ) {
        setPinned(false, "user");
      }
    };

    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && isUpwardWheel(event)) {
        unpinForUserScroll(event.target);
      }
    };

    // The document gets the key after the app handlers, so a key that a component handled is skipped.
    // With no focused element, the browser scrolls the scroll container that the user clicked last.
    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isScrollUpKey(event) || isEditableTarget(event.target)) {
        return;
      }
      if (event.target instanceof Node && container.contains(event.target)) {
        unpinForUserScroll(event.target);
      } else if (event.target === ownerDocument.body && lastPointerDownTargetRef.current !== null) {
        unpinForUserScroll(lastPointerDownTargetRef.current);
      }
    };

    // Keyboard focus scrolls the focused element into view before the focusin event,
    // and the scroll event for that move comes later.
    const handleFocusIn = () => {
      if (!isPointerPressedRef.current && hasMovedUpFromBottom()) {
        unpinForUserScroll(null);
      }
    };

    const handleRevealElement = () => {
      setPinned(false, "user");
    };

    // Touch input uses touch events, because a touch pan cancels its pointer before it scrolls.
    const handlePointerDown = (event: PointerEvent) => {
      lastPointerDownTargetRef.current = event.target;
      if (event.pointerType !== "touch") {
        isPointerPressedRef.current = true;
      }
    };

    const handleDocumentPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !container.contains(event.target)) {
        lastPointerDownTargetRef.current = null;
      }
    };

    const handleDocumentPointerEnd = (event: PointerEvent) => {
      if (event.pointerType !== "touch") {
        isPointerPressedRef.current = false;
      }
    };

    const handleTouchStart = () => {
      isPointerPressedRef.current = true;
    };

    const handleDocumentTouchEnd = () => {
      isPointerPressedRef.current = false;
    };

    const handleScroll = (event: Event) => {
      if (event.target !== container) return;

      const movedUpFromBottom = hasMovedUpFromBottom();
      const layoutUnchanged =
        container.scrollHeight === lastScrollHeightRef.current &&
        container.clientHeight === lastClientHeightRef.current;
      // Wheel, trackpad, and touch scrolls over an opaque sandboxed iframe never dispatch DOM
      // input events on the parent container (nor update :hover reliably across OOPIF boundaries),
      // so the browser chains the upward scroll directly to the container while layout is steady.
      const hasVisibleIframeScrollUp =
        movedUpFromBottom && layoutUnchanged && hasVisibleEmbeddedIframe(container);
      const hasDraggedUp = isPointerPressedRef.current && movedUpFromBottom;
      const isMovingDown = container.scrollTop > lastScrollTopRef.current;
      lastScrollTopRef.current = container.scrollTop;
      lastScrollHeightRef.current = container.scrollHeight;
      lastClientHeightRef.current = container.clientHeight;

      if (pinnedRef.current) {
        if (hasDraggedUp || hasVisibleIframeScrollUp) {
          setPinned(false, "user");
          refreshEdges();
          return;
        }
        syncScrollPosition();
        return;
      }

      if (isMovingDown && isAtBottom(container) && canPinRef.current) {
        pin();
        return;
      }
      refreshEdges();
    };

    const handleResize = () => {
      if (!isViewShown()) return;
      syncScrollPosition();
      if (pinnedRef.current && canPinRef.current) {
        onPinnedResizeRef.current?.();
      }
    };

    setPinned(pinnedRef.current);
    syncScrollPosition();

    container.addEventListener("wheel", handleWheel, { passive: true });
    container.addEventListener("focusin", handleFocusIn);
    container.addEventListener(REVEAL_ELEMENT_EVENT, handleRevealElement);
    container.addEventListener("pointerdown", handlePointerDown, { passive: true });
    container.addEventListener("touchstart", handleTouchStart, { passive: true });
    // Classify user input before the row window decides whether to preload.
    container.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    ownerDocument.addEventListener("keydown", handleDocumentKeyDown);
    ownerDocument.addEventListener("pointerdown", handleDocumentPointerDown, {
      capture: true,
      passive: true,
    });
    ownerDocument.addEventListener("pointerup", handleDocumentPointerEnd, { passive: true });
    ownerDocument.addEventListener("pointercancel", handleDocumentPointerEnd, { passive: true });
    ownerDocument.addEventListener("touchend", handleDocumentTouchEnd, { passive: true });
    ownerDocument.addEventListener("touchcancel", handleDocumentTouchEnd, { passive: true });

    // The viewport shrinks without a scroll event when a panel such as the terminal opens.
    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);
    resizeObserver.observe(content);

    return () => {
      resizeObserver.disconnect();
      container.removeEventListener("wheel", handleWheel);
      container.removeEventListener("focusin", handleFocusIn);
      container.removeEventListener(REVEAL_ELEMENT_EVENT, handleRevealElement);
      container.removeEventListener("pointerdown", handlePointerDown);
      container.removeEventListener("touchstart", handleTouchStart);
      container.removeEventListener("scroll", handleScroll, { capture: true });
      ownerDocument.removeEventListener("keydown", handleDocumentKeyDown);
      ownerDocument.removeEventListener("pointerdown", handleDocumentPointerDown, {
        capture: true,
      });
      ownerDocument.removeEventListener("pointerup", handleDocumentPointerEnd);
      ownerDocument.removeEventListener("pointercancel", handleDocumentPointerEnd);
      ownerDocument.removeEventListener("touchend", handleDocumentTouchEnd);
      ownerDocument.removeEventListener("touchcancel", handleDocumentTouchEnd);
    };
  }, [
    isViewShown,
    messagesContainerRef,
    messagesContentRef,
    pin,
    pinnedRef,
    refreshEdges,
    setPinned,
    syncScrollPosition,
  ]);

  return {
    isNearBottom: edges.nearBottom,
    isNearTop: edges.nearTop,
    pin,
    unpin,
    syncScrollPosition,
    scrollByWheel,
  };
}
