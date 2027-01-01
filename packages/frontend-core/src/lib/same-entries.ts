/** True when two maps hold the same keys with values that `same` accepts. */
export const sameEntries = <Value>(
  left: ReadonlyMap<string, Value>,
  right: ReadonlyMap<string, Value>,
  same: (left: Value, right: Value) => boolean,
): boolean => {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [key, value] of left) {
    const other = right.get(key);
    if (other === undefined || !same(value, other)) return false;
  }
  return true;
};
