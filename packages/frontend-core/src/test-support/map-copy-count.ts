/** Counts how often `run` iterates a Map that has entries, as `new Map(source)` does. */
export const countMapCopies = (run: () => void): number => {
  const original = Map.prototype[Symbol.iterator];
  let copies = 0;
  Map.prototype[Symbol.iterator] = function countedIterator(this: Map<unknown, unknown>) {
    if (this.size > 0) copies += 1;
    return original.call(this);
  };
  try {
    run();
  } finally {
    Map.prototype[Symbol.iterator] = original;
  }
  return copies;
};
