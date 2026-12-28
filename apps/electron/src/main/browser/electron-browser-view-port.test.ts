import { describe, expect, test } from "bun:test";
import { keeperWindowOptions } from "./electron-browser-view-port";

describe("the keeper window of the browser views", () => {
  test("can never take the keyboard focus", () => {
    expect(keeperWindowOptions("darwin")).toMatchObject({ x: 0, y: 0, focusable: false });
  });

  test("stays outside every screen on Linux, which ignores window opacity", () => {
    expect(keeperWindowOptions("linux")).toMatchObject({ x: -1, y: -1 });
  });
});
