import { replaceEqualDeep } from "@tanstack/react-query";
import { useLayoutEffect, useMemo, useRef } from "react";

/** The value, as the same object while it stays deep-equal, so memos and effects stay still. */
export const useSharedValue = <T>(next: T): T => {
  const previous = useRef<T | undefined>(undefined);
  const shared = useMemo(() => replaceEqualDeep(previous.current, next), [next]);
  useLayoutEffect(() => {
    previous.current = shared;
  }, [shared]);
  return shared;
};
