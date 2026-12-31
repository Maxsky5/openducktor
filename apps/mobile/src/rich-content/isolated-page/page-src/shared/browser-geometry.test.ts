import { expect, test } from "bun:test";
import { clampBrowserPan } from "./browser-geometry";

test("a new viewport, zoom or screen size keeps the picture in view", () => {
  const area = { width: 390, height: 600 };
  const portrait = { width: 390, height: 844 };
  const bottom = clampBrowserPan(area, portrait, 2, -390, -1200);
  expect(bottom).toEqual({ left: -390, top: -1088 });
  expect(clampBrowserPan(area, { width: 1280, height: 800 }, 2, bottom.left, bottom.top)).toEqual({
    left: -390,
    top: 0,
  });
  expect(clampBrowserPan(area, portrait, 1, bottom.left, bottom.top)).toEqual({
    left: 0,
    top: -244,
  });
  expect(
    clampBrowserPan({ width: 390, height: 800 }, portrait, 2, bottom.left, bottom.top),
  ).toEqual({ left: -390, top: -888 });
});

test("opening the keyboard reveals a low field and leaves a visible field in place", () => {
  const page = { width: 390, height: 660 };
  const visible = { width: 390, height: 360 };
  expect(clampBrowserPan(visible, page, 1, 0, 0, 580).top).toBe(-252);
  expect(clampBrowserPan(visible, page, 1, 0, 0, 110).top).toBe(0);
  expect(clampBrowserPan(visible, page, 1, 0, 0, 655).top).toBe(-300);
  expect(clampBrowserPan(page, page, 1, 0, -252).top).toBe(0);
});
