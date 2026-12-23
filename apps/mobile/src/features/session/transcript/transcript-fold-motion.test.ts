import { describe, expect, jest, test } from "bun:test";
import {
  cellStartOffset,
  createFoldMotionController,
  type FoldMotion,
  foldMotion,
  followPivot,
  isBelowPivot,
} from "./transcript-fold-motion";

describe("foldMotion", () => {
  test("keeps the opened row in place and moves the rows under it while the latest row is out of view", () => {
    const motion = foldMotion({
      id: 1,
      pivot: 5,
      pivotKey: "run",
      inverted: true,
      latestRowInView: false,
      delta: 120,
    });

    // The latest list is inverted, so the rows under the pivot have lower indices.
    expect(cellStartOffset(motion, 3)).toBe(-120);
    expect(cellStartOffset(motion, 5)).toBe(0);
    expect(cellStartOffset(motion, 8)).toBe(0);
  });

  test("keeps the latest row in place and moves the opened row and the rows over it", () => {
    const motion = foldMotion({
      id: 1,
      pivot: 5,
      pivotKey: "run",
      inverted: true,
      latestRowInView: true,
      delta: 120,
    });

    expect(cellStartOffset(motion, 3)).toBe(0);
    expect(cellStartOffset(motion, 5)).toBe(120);
    expect(cellStartOffset(motion, 8)).toBe(120);
  });

  test("starts the rows of a fold where they were, and moves the rows under it in a list that is not inverted", () => {
    const motion = foldMotion({
      id: 1,
      pivot: 5,
      pivotKey: "run",
      inverted: false,
      latestRowInView: true,
      delta: -80,
    });

    expect(cellStartOffset(motion, 7)).toBe(80);
    expect(cellStartOffset(motion, 5)).toBe(0);
    expect(cellStartOffset(null, 7)).toBe(0);
  });
});

test("covers a row that comes under the pivot during a fold", () => {
  const items = ["bottom", "answer", "run", "question"].map((key) => ({ key }));
  const motion = foldMotion({
    id: 1,
    pivot: 2,
    pivotKey: "run",
    inverted: true,
    latestRowInView: true,
    delta: -80,
  });
  expect(followPivot(motion, items)).toBe(motion);
  const withDuration = items.toSpliced(2, 0, { key: "answer:duration" });
  const followed = followPivot(motion, withDuration);
  expect(followed).toMatchObject({ pivot: 3, pivotOffset: -80 });
  expect(followed && isBelowPivot(followed, 2)).toBe(true);
  expect(followPivot(motion, items.toSpliced(2, 1))).toBeNull();
});

describe("createFoldMotionController", () => {
  test("starts a motion, runs it once, and ends it after its time", () => {
    jest.useFakeTimers();
    try {
      let motion: FoldMotion | null = null;
      const motions = createFoldMotionController((update) => {
        motion = update(motion);
      });
      const id = motions.nextId();
      motions.start(
        foldMotion({
          id,
          pivot: 2,
          pivotKey: null,
          inverted: true,
          latestRowInView: false,
          delta: 40,
        }),
        20,
      );

      expect(motion).toMatchObject({ id, phase: "start" });
      motions.advance(id + 1);
      expect(motion).toMatchObject({ phase: "start" });
      motions.advance(id);
      expect(motion).toMatchObject({ phase: "run" });
      const running = motion;
      motions.advance(id);
      expect(motion).toBe(running);
      expect(motions.nextId()).toBe(id + 1);
      jest.advanceTimersByTime(19);
      expect(motion).toBe(running);
      jest.advanceTimersByTime(1);
      expect(motion).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
