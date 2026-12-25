type Timer = ReturnType<typeof setTimeout>;

/**
 * Tracks the timers of the tests and returns a function that stops the ones that still wait.
 *
 * While a timer waits, Bun on Windows can sleep until that timer is due instead of running a
 * `setImmediate` callback. React waits for `setImmediate` in each async `act()` call, so one
 * leftover timer, such as a cache timer of 10 minutes, delays each later test by up to a second.
 */
export const trackTimers = (): (() => void) => {
  const waiting = new Set<Timer>();
  const start = globalThis.setTimeout;
  const repeat = globalThis.setInterval;

  Object.assign(globalThis, {
    setTimeout: Object.assign(
      <Args extends unknown[]>(
        callback: (...args: Args) => void,
        delay = 0,
        ...args: Args
      ): Timer => {
        const timer = start(() => {
          waiting.delete(timer);
          callback(...args);
        }, delay);
        // A timer of 0 or 1 ms ends at once, and libraries use it to finish an unmount.
        if (delay > 1) waiting.add(timer);
        return timer;
      },
      start,
    ),
    setInterval: Object.assign(
      <Args extends unknown[]>(
        callback: (...args: Args) => void,
        delay = 0,
        ...args: Args
      ): Timer => {
        const timer = repeat(callback, delay, ...args);
        waiting.add(timer);
        return timer;
      },
      repeat,
    ),
  });

  return () => {
    for (const timer of waiting) clearTimeout(timer);
    waiting.clear();
  };
};
