import { describe, expect, test } from "bun:test";
import { scrollOffsetToShowRow } from "./suggestion-list-scroll";

describe("scrollOffsetToShowRow", () => {
  const viewport = { offset: 100, height: 256 };

  test("keeps the list still when the row shows", () => {
    expect(scrollOffsetToShowRow({ top: 120, height: 48 }, viewport)).toBeNull();
  });

  test("scrolls up to the top edge of a row above the list", () => {
    expect(scrollOffsetToShowRow({ top: 40, height: 48 }, viewport)).toBe(40);
  });

  test("scrolls down to the bottom edge of a row below the list", () => {
    expect(scrollOffsetToShowRow({ top: 900, height: 48 }, viewport)).toBe(692);
  });
});
