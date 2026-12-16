/**
 * Ref-counts active viewers of a disposable resource key (such as a device cache file URI or a
 * `blob:` URL) and defers calling `dispose(key)` until the final retainer releases it.
 */
export const createRetainedResources = (dispose: (key: string) => void) => {
  const retainers = new Map<string, number>();
  const pendingDisposals = new Set<string>();
  return {
    retain(key: string): () => void {
      retainers.set(key, (retainers.get(key) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const remaining = (retainers.get(key) ?? 0) - 1;
        if (remaining > 0) {
          retainers.set(key, remaining);
          return;
        }
        retainers.delete(key);
        if (pendingDisposals.delete(key)) {
          dispose(key);
        }
      };
    },
    remove(key: string): void {
      if ((retainers.get(key) ?? 0) > 0) {
        pendingDisposals.add(key);
        return;
      }
      dispose(key);
    },
    clear(): void {
      retainers.clear();
      pendingDisposals.clear();
    },
  };
};
