import { describe, expect, test } from "bun:test";
import { readTranscriptGrowth, readTranscriptTail } from "./transcript-growth";

/** An inverted list, from the bottom edge up: each row lies over the rows before it. */
const layOut = (rows: readonly (readonly [key: string, height: number])[]) => {
  const layouts = new Map<number, { y: number; height: number }>();
  let y = 0;
  rows.forEach(([, height], index) => {
    layouts.set(index, { y, height });
    y += height;
  });
  return { items: rows.map(([key]) => ({ key })), layoutOf: (index: number) => layouts.get(index) };
};

const before = [
  ["bottom", 16],
  ["answer", 40],
  ["run", 85],
  ["prompt", 60],
] as const;

const growthTo = (after: readonly (readonly [string, number])[]) => {
  const previous = layOut(before);
  const next = layOut(after);
  const tail = readTranscriptTail(previous.items, previous.layoutOf);
  if (!tail) throw new Error("The list has a latest row.");
  return readTranscriptGrowth(tail, next.items, next.layoutOf);
};

describe("readTranscriptGrowth", () => {
  test.each([
    [
      "new rows under the latest row",
      [before[0], ["next", 33], ["tool", 50], ...before.slice(1)],
      { tail: 83, inserted: 0, aboveIndex: null },
    ],
    [
      "a latest row that grows",
      [before[0], ["answer", 62], ...before.slice(2)],
      { tail: 22, inserted: 0, aboveIndex: null },
    ],
    [
      "a row that comes over a latest row that grows",
      [before[0], ["answer", 68], ["answer:duration", 57], ...before.slice(2)],
      { tail: 28, inserted: 57, aboveIndex: 3 },
    ],
    [
      "a latest row that splits into parts",
      [before[0], ["answer:part-2", 30], ["answer:part-1", 50], ...before.slice(2)],
      { tail: 40, inserted: 0, aboveIndex: null },
    ],
  ] as const)("measures %s", (_label, after, expected) => {
    expect(growthTo(after)).toEqual(expected);
  });

  test.each([
    ["nothing changes", before],
    ["the latest row gets shorter", [before[0], ["answer", 20], ...before.slice(2)]],
    ["a row far up changes", [...before.slice(0, 3), ["prompt", 200]]],
    ["an earlier page comes", [...before, ["earlier", 300]]],
    ["other rows take the place of the latest rows", [before[0], ["other", 40], ["rows", 90]]],
  ] as const)("gives no growth when %s", (_label, after) => {
    expect(growthTo(after)).toBeNull();
  });
});
