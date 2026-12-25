import { createRequire } from "node:module";

/**
 * Makes each `setImmediate` callback run without delay on Windows.
 *
 * While a timer waits, Bun 1.4.5 on Windows can sleep until that timer is due instead of running a
 * pending `setImmediate` callback. React waits for `setImmediate` in each async `act()` call, so a
 * test then stands still for up to a second. A timer of 0 ms wakes the event loop at once.
 *
 * Bun 1.5.1-canary runs the callback on time. Remove this module when the repository uses that version.
 */
export const wakeImmediatesOnWindows = (): void => {
  if (process.platform !== "win32") return;
  const startImmediate = globalThis.setImmediate;
  const startTimer = globalThis.setTimeout;
  const setImmediateAndWake = Object.assign(
    <Args extends unknown[]>(callback: (...args: Args) => void, ...args: Args) => {
      const immediate = startImmediate(callback, ...args);
      startTimer(() => {}, 0);
      return immediate;
    },
    startImmediate,
  );
  // React reads the function from the `timers` module.
  const timers = createRequire(import.meta.url)("node:timers");
  Object.assign(timers, { setImmediate: setImmediateAndWake });
  Object.assign(globalThis, { setImmediate: setImmediateAndWake });
};
