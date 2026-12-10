import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * A callback with one identity for the life of the component that always calls the latest
 * `callback`. Use it to pass a callback that closes over changing values to memoized children.
 * Call it from events, not during render: the latest `callback` is in place after the commit.
 */
export const useStableCallback = <Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
): ((...args: Args) => Result) => {
  const latest = useRef(callback);
  useLayoutEffect(() => {
    latest.current = callback;
  });
  return useCallback((...args: Args) => latest.current(...args), []);
};
