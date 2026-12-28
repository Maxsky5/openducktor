type MediaQueryListener = (event: { matches: boolean }) => void;

type FakeMediaQueryList = {
  matches: boolean;
  listeners: Set<MediaQueryListener>;
  addEventListener: (type: string, listener: MediaQueryListener) => void;
  removeEventListener: (type: string, listener: MediaQueryListener) => void;
  emit: (matches: boolean) => void;
};

const originalMatchMedia = globalThis.matchMedia;

/** Answers every media query with one list, which a test changes with `emit`. */
export const installFakeMatchMedia = (matches: boolean): FakeMediaQueryList => {
  const query: FakeMediaQueryList = {
    matches,
    listeners: new Set<MediaQueryListener>(),
    addEventListener: (_type, listener) => {
      query.listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      query.listeners.delete(listener);
    },
    emit: (nextMatches) => {
      query.matches = nextMatches;
      for (const listener of query.listeners) {
        listener({ matches: nextMatches });
      }
    },
  };

  // SAFETY: the test owns this global and replaces the browser media query API with a stub.
  (globalThis as any).matchMedia = () => query;
  return query;
};

export const restoreMatchMedia = (): void => {
  globalThis.matchMedia = originalMatchMedia;
};
