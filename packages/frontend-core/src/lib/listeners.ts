/** The change listeners of one store. */
export const createListeners = () => {
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Reads the live set, so a listener that another listener removes gets no call. */
    notify: (): void => {
      for (const listener of listeners) listener();
    },
    clear: (): void => {
      listeners.clear();
    },
  };
};
