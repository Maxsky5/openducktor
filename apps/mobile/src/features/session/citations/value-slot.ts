import { useLayoutEffect, useSyncExternalStore } from "react";

/** A value that one part of the session screen sets and other parts read and follow. */
export type ValueSlot<Value> = {
  read: () => Value;
  set: (value: Value) => void;
  subscribe: (listener: () => void) => () => void;
};

/** A slot that tells its listeners when its value changes. */
export const createValueSlot = <Value>(initial: Value): ValueSlot<Value> => {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => value,
    set(next) {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of Array.from(listeners)) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};

/** The subscribe of a missing slot, for `useSyncExternalStore`. */
export const subscribeToNothing = (): (() => void) => () => {};

/** Sets the value in the slot while the component is mounted, and clears it after. */
export const usePublishToSlot = <Value>(
  slot: ValueSlot<Value | null>,
  value: Value | null,
): void => {
  useLayoutEffect(() => {
    slot.set(value);
    return () => slot.set(null);
  }, [slot, value]);
};

/** The value of the slot. */
export const useSlotValue = <Value>(slot: ValueSlot<Value>): Value =>
  useSyncExternalStore(slot.subscribe, slot.read, slot.read);
