import { useCallback, useMemo, useState } from "react";

/** Counts async work for each key, without a render when the work starts or ends. */
export type InFlightWork = {
  hasInFlight: (key: string) => boolean;
  /** Returns the function that ends the work. */
  begin: (key: string) => () => void;
};

/**
 * Counts async work for each key. `isActive` reads render state, and `hasInFlight` reads the
 * work that started before the next render.
 */
type AsyncActivityTracker = InFlightWork & {
  isActive: (key: string) => boolean;
};

/** `onChange` gets the keys with work each time that work starts or ends. */
export const createInFlightWork = (
  onChange: (activeKeys: ReadonlySet<string>) => void = () => {},
): InFlightWork => {
  // Several works can share one key, so a key stays in flight until its last work ends.
  const countByKey = new Map<string, number>();
  const change = (key: string, by: 1 | -1): void => {
    const count = (countByKey.get(key) ?? 0) + by;
    if (count > 0) countByKey.set(key, count);
    else countByKey.delete(key);
    onChange(new Set(countByKey.keys()));
  };
  return {
    hasInFlight: (key) => countByKey.has(key),
    begin: (key) => {
      let finished = false;
      change(key, 1);
      return () => {
        if (finished) return;
        finished = true;
        change(key, -1);
      };
    },
  };
};

export const useInFlightWork = (): InFlightWork => useState(() => createInFlightWork())[0];

export const useAsyncActivityTracker = (): AsyncActivityTracker => {
  const [activeKeys, setActiveKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [work] = useState(() => createInFlightWork(setActiveKeys));
  const isActive = useCallback((key: string): boolean => activeKeys.has(key), [activeKeys]);
  return useMemo(() => ({ ...work, isActive }), [isActive, work]);
};
