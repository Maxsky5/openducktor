import { Effect } from "effect";

/** Lets a test wait for a condition. Call `notify` after each change that can make it true. */
export const createTestSignal = () => {
  const listeners = new Set<() => void>();
  return {
    notify: (): void => {
      for (const listener of listeners) listener();
    },
    /**
     * Fails after `limitMs`. Keep the limit below the time limit of the test, so the test can still
     * dispose its host.
     */
    until: (
      condition: () => boolean,
      { limitMs, failure }: { limitMs: number; failure: () => string },
    ): Effect.Effect<void, Error> =>
      Effect.callback<void>((resume) => {
        const check = () => {
          if (!condition()) return;
          listeners.delete(check);
          resume(Effect.void);
        };
        listeners.add(check);
        check();
        return Effect.sync(() => listeners.delete(check));
      }).pipe(
        Effect.timeoutOrElse({
          duration: limitMs,
          orElse: () => Effect.fail(new Error(failure())),
        }),
      ),
  };
};
