import { timeoutManager } from "@tanstack/react-query";

type QueryTimer = Parameters<typeof timeoutManager.clearTimeout>[0];
const pending = new Map<QueryTimer, ReturnType<typeof setTimeout>>();
const cancel = (id: QueryTimer): void => {
  clearTimeout(pending.get(id));
  pending.delete(id);
};

timeoutManager.setTimeoutProvider({
  setTimeout: (callback, delay) => {
    const timer = setTimeout(() => {
      pending.delete(timer);
      callback();
    }, delay);
    pending.set(timer, timer);
    return timer;
  },
  clearTimeout: cancel,
  setInterval: (callback, delay) => {
    const timer = setInterval(callback, delay);
    pending.set(timer, timer);
    return timer;
  },
  clearInterval: cancel,
});

/**
 * Stops the timers that TanStack Query left behind, such as the timer that removes an unused cache
 * entry after 10 minutes. While any timer waits, Bun on Windows can sleep until the next timer
 * instead of running a `setImmediate` callback, so each later `act()` call can take up to a second.
 */
export const clearQueryTimers = (): void => {
  for (const timer of pending.values()) clearTimeout(timer);
  pending.clear();
};
