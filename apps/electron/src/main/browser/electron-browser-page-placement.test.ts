import { describe, expect, test } from "bun:test";
import { createPagePlacement } from "./electron-browser-page-placement";

const WINDOW_ID = 7;
const RIGHT_PANEL = { x: 900, y: 40, width: 500, height: 600 };
const DESKTOP = { width: 1280, height: null };

/** A 1280 × 1600 page in a 500 × 600 area. */
const tallPage = () => {
  const placement = createPagePlacement({ width: 1280, height: 1600 });
  placement.show(WINDOW_ID, { x: 0, y: 0, width: 500, height: 600 }, false);
  return placement;
};

const panOf = (placement: ReturnType<typeof createPagePlacement>) => placement.layout()?.layout.pan;

describe("the pan of a page", () => {
  const cases: Array<[string, { x: number; y: number }, { x: number; y: number }]> = [
    ["keeps a pan inside the page", { x: 300, y: 200 }, { x: 300, y: 200 }],
    ["stops at the start of the page", { x: -50, y: -10 }, { x: 0, y: 0 }],
    ["stops at the far edge of the page", { x: 5000, y: 5000 }, { x: 780, y: 1000 }],
  ];
  test.each(cases)("%s", (_name, pan, clamped) => {
    const placement = tallPage();
    placement.panTo(pan);
    expect(panOf(placement)).toEqual(clamped);
  });

  test("a page that fits its area never pans", () => {
    const placement = createPagePlacement({ width: 390, height: 600 });
    placement.show(WINDOW_ID, { x: 0, y: 0, width: 500, height: 600 }, false);
    expect(placement.panTo({ x: 40, y: 40 })).toBe(false);
    expect(panOf(placement)).toEqual({ x: 0, y: 0 });
  });

  test("each pan and each new page size keeps the pan inside the page", () => {
    const placement = createPagePlacement(DESKTOP);
    placement.show(WINDOW_ID, RIGHT_PANEL, false);
    expect(placement.panBy(5000)).toBe(true);
    expect(panOf(placement)).toEqual({ x: 780, y: 0 });
    expect(placement.panBy(10)).toBe(false);
    placement.setViewport({ width: 1000, height: null });
    expect(panOf(placement)).toEqual({ x: 500, y: 0 });
  });
});

describe("a reveal", () => {
  const box = (x: number, y: number) => ({ x, y, width: 42, height: 42 });
  type Point = { x: number; y: number };
  const cases: Array<[string, Point, ReturnType<typeof box>, Point]> = [
    ["keeps the pan for a box that shows", { x: 0, y: 0 }, box(100, 100), { x: 0, y: 0 }],
    ["pans right by the least distance", { x: 0, y: 0 }, box(1079, 100), { x: 621, y: 0 }],
    ["pans left to the box start", { x: 621, y: 0 }, box(200, 100), { x: 200, y: 0 }],
    ["pans down by the least distance", { x: 0, y: 0 }, box(100, 900), { x: 0, y: 342 }],
  ];
  test.each(cases)("%s", (_name, pan, revealed, next) => {
    const placement = tallPage();
    placement.panTo(pan);
    placement.reveal(revealed);
    expect(panOf(placement)).toEqual(next);
  });

  test("shows the start of a box that is larger than the area", () => {
    const placement = tallPage();
    placement.reveal({ x: 700, y: 0, width: 600, height: 10 });
    expect(panOf(placement)).toEqual({ x: 700, y: 0 });
  });

  test("waits while no window shows the page, and pans once at the next show", () => {
    const placement = createPagePlacement(DESKTOP);
    expect(placement.reveal(box(1079, 100))).toBe(false);
    expect(placement.layout()).toBeNull();
    placement.show(WINDOW_ID, RIGHT_PANEL, false);
    expect(panOf(placement)).toEqual({ x: 621, y: 0 });
    placement.panTo({ x: 0, y: 0 });
    placement.show(WINDOW_ID, RIGHT_PANEL, false);
    expect(panOf(placement)).toEqual({ x: 0, y: 0 });
  });
});

describe("the placement of a page", () => {
  test("a viewport wins over the area, and a free height follows the area", () => {
    const placement = createPagePlacement(DESKTOP);
    placement.show(WINDOW_ID, RIGHT_PANEL, true);
    expect(placement.layout()).toEqual({
      windowId: WINDOW_ID,
      layout: {
        area: RIGHT_PANEL,
        page: { width: 1280, height: 600 },
        pan: { x: 0, y: 0 },
        covered: true,
      },
    });
    expect(placement.setViewport(null)).toBe(true);
    expect(placement.pageSize()).toEqual({ width: 500, height: 600 });
  });

  test("a page that no panel showed has the default size, and a hidden page keeps its size", () => {
    const placement = createPagePlacement(null);
    expect(placement.pageSize()).toEqual({ width: 1280, height: 800 });
    placement.show(WINDOW_ID, RIGHT_PANEL, false);
    placement.hide();
    expect(placement.layout()).toBeNull();
    expect(placement.pageSize()).toEqual({ width: 500, height: 600 });
  });

  test("gives its window each pan once, and again after each new show", () => {
    const placement = createPagePlacement(DESKTOP);
    expect(placement.takePanChange()).toBeNull();
    placement.show(WINDOW_ID, RIGHT_PANEL, false);
    expect(placement.takePanChange()).toEqual({ windowId: WINDOW_ID, pan: { x: 0, y: 0 } });
    expect(placement.takePanChange()).toBeNull();
    placement.panBy(300);
    expect(placement.takePanChange()).toEqual({ windowId: WINDOW_ID, pan: { x: 300, y: 0 } });

    placement.hide();
    placement.show(WINDOW_ID, RIGHT_PANEL, false);
    expect(placement.takePanChange()).toEqual({ windowId: WINDOW_ID, pan: { x: 300, y: 0 } });
    placement.show(8, RIGHT_PANEL, false);
    expect(placement.takePanChange()).toEqual({ windowId: 8, pan: { x: 300, y: 0 } });
  });
});
