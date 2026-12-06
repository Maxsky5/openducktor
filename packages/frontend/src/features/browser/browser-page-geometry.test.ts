import { describe, expect, test } from "bun:test";
import type { BrowserViewport } from "@openducktor/contracts";
import { browserPageLayout, visiblePageBox, windowPageSize } from "./browser-page-geometry";

const REGION = { width: 500, height: 600 };

describe("windowPageSize", () => {
  test("a viewport sets the page size in window CSS px, and a free height follows the area", () => {
    expect(windowPageSize({ width: 1280, height: null }, 1.25, REGION)).toEqual({
      width: 1024,
      height: 600,
    });
    expect(windowPageSize({ width: 390, height: 844 }, 1, REGION)).toEqual({
      width: 390,
      height: 844,
    });
    expect(windowPageSize(null, 1.25, REGION)).toEqual(REGION);
  });
});

describe("visiblePageBox", () => {
  test("a narrow page covers only its own width of the slot, from the slot corner", () => {
    const slot = { left: 900, top: 40, width: 500, height: 600 };
    expect(visiblePageBox(slot, { width: 390, height: null }, 1)).toEqual({
      left: 900,
      top: 40,
      width: 390,
      height: 600,
    });
    expect(visiblePageBox(slot, { width: 1280, height: null }, 1)).toEqual(slot);
    expect(visiblePageBox(slot, null, 1.25)).toEqual(slot);
  });
});

describe("browserPageLayout", () => {
  const cases: Array<[string, BrowserViewport | null, boolean, boolean]> = [
    ["a page that fits its panel", null, false, false],
    ["a wide page with a free height", { width: 1280, height: null }, true, false],
    ["a narrow page with a free height", { width: 390, height: null }, false, false],
    ["a tall narrow page", { width: 400, height: 900 }, false, true],
    ["a wide and tall page", { width: 1280, height: 900 }, true, true],
    // The page fits the width only while no vertical strip takes room from it.
    ["a page that the vertical strip makes too wide", { width: 495, height: 900 }, true, true],
    // The page fits the height only while no horizontal strip takes room from it.
    ["a page that the horizontal strip makes too tall", { width: 1280, height: 595 }, true, true],
  ];
  test.each(cases)("%s", (_name, viewport, horizontal, vertical) => {
    expect(browserPageLayout(viewport, 1, REGION, true).strips).toEqual({ horizontal, vertical });
  });

  test("each strip takes its room from the page area, and a free height follows the area", () => {
    expect(browserPageLayout({ width: 1280, height: null }, 1, REGION, true)).toEqual({
      strips: { horizontal: true, vertical: false },
      area: { width: 500, height: 590 },
      page: { width: 1280, height: 590 },
    });
  });

  test("a region that shows no page, or is not measured yet, has no strip", () => {
    const wide = { width: 1280, height: 900 };
    expect(browserPageLayout(wide, 1, REGION, false)).toEqual({
      strips: { horizontal: false, vertical: false },
      area: REGION,
      page: wide,
    });
    expect(browserPageLayout(wide, 1, null, true).strips).toEqual({
      horizontal: false,
      vertical: false,
    });
  });
});
