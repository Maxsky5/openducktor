export type SessionStartGate<Result> = {
  run: (key: string, start: () => Promise<Result>, mode?: "coalesce" | "queue") => Promise<Result>;
  clear: () => void;
};

export const createSessionStartGate = <Result>(): SessionStartGate<Result> => {
  const lastStartByKey = new Map<string, Promise<Result>>();
  let generation = 0;

  return {
    run: (key, start, mode = "coalesce") => {
      const previousStart = lastStartByKey.get(key);
      if (previousStart && mode === "coalesce") {
        return previousStart;
      }

      const queuedGeneration = generation;
      const startIfCurrent = (): Promise<Result> => {
        if (queuedGeneration !== generation) {
          throw new Error("Session start gate was cleared.");
        }
        return start();
      };
      const startPromise = previousStart
        ? previousStart
            .then(
              () => undefined,
              () => undefined,
            )
            .then(startIfCurrent)
        : startIfCurrent();
      lastStartByKey.set(key, startPromise);
      const clearStart = (): void => {
        if (lastStartByKey.get(key) === startPromise) {
          lastStartByKey.delete(key);
        }
      };
      void startPromise.then(clearStart, clearStart);
      return startPromise;
    },
    clear: () => {
      generation += 1;
      lastStartByKey.clear();
    },
  };
};
