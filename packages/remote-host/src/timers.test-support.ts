import { spyOn } from "bun:test";

type NativeTimer = ReturnType<typeof setTimeout>;

/** The timers of one delay that are still scheduled, and the restore of the native functions. */
export type HeldTimers = {
  /** Runs the callback of a held timer early, keyed by its timer. */
  readonly held: Map<NativeTimer, () => void>;
  restore(): void;
};

const holdTimers = (
  setName: "setTimeout" | "setInterval",
  clearName: "clearTimeout" | "clearInterval",
  delay: number,
): HeldTimers => {
  const held = new Map<NativeTimer, () => void>();
  const nativeSet = globalThis[setName];
  const nativeClear = globalThis[clearName];
  const sets = spyOn(globalThis, setName).mockImplementation(
    // SAFETY: the replacement takes the arguments of the native function and returns its timer.
    ((callback: (...args: unknown[]) => void, timerDelay?: number, ...args: unknown[]) => {
      const timer = nativeSet(callback, timerDelay, ...args);
      if (timerDelay === delay) held.set(timer, () => callback(...args));
      return timer;
    }) as typeof setTimeout,
  );
  const clears = spyOn(globalThis, clearName).mockImplementation(
    // SAFETY: the replacement takes the timer of the native function.
    ((timer?: NativeTimer) => {
      if (timer !== undefined) held.delete(timer);
      nativeClear(timer);
    }) as typeof clearTimeout,
  );
  return {
    held,
    restore: () => {
      sets.mockRestore();
      clears.mockRestore();
    },
  };
};

/**
 * Lets a test run the timeouts of one delay early. Every timeout still runs natively, and a
 * cleared timeout leaves `held`.
 */
export const holdTimeouts = (delay: number): HeldTimers =>
  holdTimers("setTimeout", "clearTimeout", delay);

/**
 * Lets a test run the intervals of one delay early. Every interval still runs natively, and a
 * cleared interval leaves `held`.
 */
export const holdIntervals = (delay: number): HeldTimers =>
  holdTimers("setInterval", "clearInterval", delay);
