/** A device source that a test changes by hand. */
export const manualSource = <Value>(initial: Value) => {
  let value = initial;
  const listeners = new Set<(next: Value) => void>();
  return {
    current: () => value,
    subscribe(listener: (next: Value) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh: () => {},
    invalidate: () => {},
    emit(next: Value) {
      value = next;
      for (const listener of listeners) listener(next);
    },
  };
};
