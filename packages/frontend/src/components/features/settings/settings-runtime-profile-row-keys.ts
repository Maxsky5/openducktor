import { useRef } from "react";

export type KeyedRow<T> = { item: T; rowKey: string; index: number };

export const useStableRowKeys = (length: number, prefix: string) => {
  const ref = useRef<{ nextId: number; keys: string[] }>({ nextId: 0, keys: [] });
  while (ref.current.keys.length < length) {
    ref.current.keys.push(`${prefix}-${ref.current.nextId++}`);
  }
  if (ref.current.keys.length > length) {
    ref.current.keys.length = length;
  }

  return {
    pairRows: <T>(items: readonly T[]): KeyedRow<T>[] =>
      items.map((item, index) => ({
        item,
        rowKey: ref.current.keys[index] ?? `${prefix}-ext-${index}`,
        index,
      })),
    appendKey: () => {
      ref.current.keys.push(`${prefix}-${ref.current.nextId++}`);
    },
    removeKeyAt: (index: number) => {
      ref.current.keys.splice(index, 1);
    },
    swapKeys: (first: number, second: number) => {
      const { keys } = ref.current;
      const left = keys[first];
      const right = keys[second];
      if (left === undefined || right === undefined) return;
      keys[first] = right;
      keys[second] = left;
    },
  };
};
