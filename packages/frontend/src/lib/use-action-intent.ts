import { type FocusEvent, type PointerEvent, useEffect, useRef } from "react";

/** A pointer that only crosses a control moves again before this time. */
const POINTER_REST_MS = 50;

/** The keyboard focus moves in steps, so it rests longer. A held Tab key takes about 33 ms a step. */
const FOCUS_REST_MS = 100;

/**
 * Handlers that call `onIntent` before a click on a control: when the pointer or the keyboard focus
 * rests on it, and when the pointer presses it. A rest calls once for each visit. A touch does not
 * call, because it can start a scroll.
 */
export function useActionIntent(onIntent: (() => void) | undefined) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hasRested = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);

  const waitForRest = (ms: number): void => {
    clearTimeout(timer.current);
    if (!onIntent || hasRested.current) return;
    timer.current = setTimeout(() => {
      hasRested.current = true;
      onIntent();
    }, ms);
  };
  const waitForPointer = (event: PointerEvent): void => {
    if (event.pointerType !== "touch") waitForRest(POINTER_REST_MS);
  };
  const leave = (): void => {
    clearTimeout(timer.current);
    hasRested.current = false;
  };

  return {
    onPointerEnter: waitForPointer,
    // cmdk replaces the `onPointerMove` of an item with its own handler.
    onPointerMoveCapture: waitForPointer,
    onPointerLeave: leave,
    onPointerDown: (event: PointerEvent): void => {
      if (event.pointerType !== "touch" && event.button === 0) onIntent?.();
    },
    onFocus: (event: FocusEvent<HTMLElement>): void => {
      if (event.currentTarget.matches(":focus-visible")) waitForRest(FOCUS_REST_MS);
    },
    onBlur: leave,
  };
}
