import { describe, expect, jest, test } from "bun:test";
import {
  createFoldMotionStarter,
  type FoldMotion,
  foldMotion,
  followPivots,
  initialCellShift,
  isBelowPivot,
  shiftCell,
} from "./transcript-fold-motion";

const motionOf = (
  id: number,
  rule: { inverted: boolean; latestRowInView: boolean; delta: number },
): FoldMotion => ({ id, ...foldMotion({ pivot: 5, pivotKey: "run", ...rule }) });

const topOf = (motion: FoldMotion, index: number) =>
  shiftCell(initialCellShift([]), [motion], index).top;

describe("foldMotion", () => {
  test("keeps the opened row in place and moves the rows under it while the latest row is out of view", () => {
    const motion = motionOf(1, { inverted: true, latestRowInView: false, delta: 120 });
    // The latest list is inverted, so the rows under the pivot have lower indices.
    expect([3, 5, 8].map((index) => topOf(motion, index))).toEqual([-120, null, null]);
  });

  test("keeps the latest row in place and moves the opened row and the rows over it", () => {
    const motion = motionOf(1, { inverted: true, latestRowInView: true, delta: 120 });
    expect([3, 5, 8].map((index) => topOf(motion, index))).toEqual([null, 120, 120]);
  });

  test("starts the rows of a fold where they were, and moves the rows under it in a list that is not inverted", () => {
    const motion = motionOf(1, { inverted: false, latestRowInView: true, delta: -80 });
    expect([7, 5].map((index) => topOf(motion, index))).toEqual([80, null]);
  });
});

describe("shiftCell", () => {
  const open = motionOf(1, { inverted: true, latestRowInView: true, delta: 120 });
  const fold = motionOf(2, { inverted: true, latestRowInView: true, delta: -50 });

  test("adds each motion once, and keeps the offset after the motions end", () => {
    const first = shiftCell(initialCellShift([]), [open], 6);
    expect(first.top).toBe(120);
    expect(shiftCell(first, [open], 6)).toBe(first);
    const second = shiftCell(first, [open, fold], 6);
    expect(second.top).toBe(70);
    expect(shiftCell(second, [], 6)).toBe(second);
  });

  test("leaves a cell that mounts during a motion at its place", () => {
    const shift = initialCellShift([open]);
    expect(shiftCell(shift, [open], 6).top).toBeNull();
    expect(shiftCell(shift, [open, fold], 6).top).toBe(-50);
  });
});

test("covers a row that comes under the pivot during a fold", () => {
  const items = ["bottom", "answer", "run", "question"].map((key) => ({ key }));
  const motions: FoldMotion[] = [
    { ...motionOf(1, { inverted: true, latestRowInView: true, delta: -80 }), pivot: 2 },
  ];
  // Streamed text gives new items, and the cells render for each new list of motions.
  expect(followPivots(motions, [...items])).toBe(motions);
  const [followed] = followPivots(motions, items.toSpliced(2, 0, { key: "answer:duration" }));
  expect(followed).toMatchObject({ pivot: 3, pivotOffset: -80 });
  expect(followed && isBelowPivot(followed, 2)).toBe(true);
  expect(followPivots(motions, items.toSpliced(2, 1))).toEqual([]);
});

test("a list runs motions that overlap, and ends each after its own time", () => {
  jest.useFakeTimers();
  try {
    let motions: readonly FoldMotion[] = [];
    const startMotion = createFoldMotionStarter((update) => {
      motions = update(motions);
    });
    const ids = () => motions.map(({ id }) => id);
    const rule = { pivot: 2, pivotKey: null, inverted: true, latestRowInView: false, delta: 40 };
    startMotion(foldMotion(rule));
    jest.advanceTimersByTime(200);
    startMotion(foldMotion(rule));
    expect(ids()).toEqual([1, 2]);
    jest.advanceTimersByTime(200);
    expect(ids()).toEqual([2]);
    jest.advanceTimersByTime(200);
    expect(ids()).toEqual([]);
  } finally {
    jest.useRealTimers();
  }
});
