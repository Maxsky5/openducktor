import { describe, expect, test } from "bun:test";
import { ACTION_WIDTH, swipeTarget } from "./swipe-row-motion";

describe("session row swipes", () => {
  test("opens either side with a drag or a flick and closes on a short drag or reverse flick", () => {
    for (const sign of [-1, 1]) {
      const open = sign * ACTION_WIDTH;
      expect(swipeTarget(open * 0.75, 0, true, true)).toBe(open);
      expect(swipeTarget(open * 0.25, sign * 700, true, true)).toBe(open);
      expect(swipeTarget(open * 0.25, 0, true, true)).toBe(0);
      expect(swipeTarget(open * 0.75, -sign * 700, true, true)).toBe(0);
    }
  });

  test("a fast swipe cannot open an unavailable action", () => {
    expect(swipeTarget(60, 700, true, false)).toBe(0);
    expect(swipeTarget(-60, -700, false, true)).toBe(0);
  });
});
