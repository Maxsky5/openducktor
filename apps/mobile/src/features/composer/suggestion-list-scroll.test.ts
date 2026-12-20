import { describe, expect, test } from "bun:test";
import { scrollOffsetToShowRow } from "./suggestion-list-scroll";

describe("scrollOffsetToShowRow", () => {
  const viewport = { offset: 100, height: 256 };

  test("keeps the list still when the row shows", () => {
    expect(scrollOffsetToShowRow({ top: 120, height: 48 }, viewport, 3)).toBeNull();
  });

  test("scrolls up to the top edge of a row above the list", () => {
    expect(scrollOffsetToShowRow({ top: 40, height: 48 }, viewport, 1)).toBe(40);
  });

  test("scrolls down to the bottom edge of a row below the list", () => {
    expect(scrollOffsetToShowRow({ top: 900, height: 48 }, viewport, 18)).toBe(692);
  });

  test("keeps the name visible when a match is taller than the list", () => {
    const row = { top: 300, height: 180 };
    expect(scrollOffsetToShowRow(row, { offset: 0, height: 110 }, 2)).toBe(300);
    expect(scrollOffsetToShowRow(row, { offset: 300, height: 110 }, 2)).toBeNull();
  });

  test("waits for the viewport before scrolling past a notice", () => {
    expect(scrollOffsetToShowRow({ top: 94, height: 56 }, { offset: 0, height: 0 }, 0)).toBeNull();
  });
});
