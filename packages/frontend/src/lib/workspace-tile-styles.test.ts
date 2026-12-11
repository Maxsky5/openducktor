import { describe, expect, test } from "bun:test";
import { noColorTileClasses, tileColorFaceStyle } from "./workspace-tile-styles";

describe("tileColorFaceStyle", () => {
  test("returns the opaque color with a label color picked by contrast", () => {
    expect(tileColorFaceStyle("#3b82f6")).toEqual({
      backgroundColor: "#3b82f6",
      color: "#000000",
    });
  });

  test("carries no active marker, so a color sample never reads as an active tile", () => {
    expect(tileColorFaceStyle("#3b82f6")).not.toHaveProperty("outlineColor");
  });
});

describe("noColorTileClasses", () => {
  test("marks the selected tile with the active tile colors of the theme", () => {
    expect(noColorTileClasses(true)).toBe(
      "bg-workspace-rail-tile-active text-workspace-rail-tile-active-foreground hover:bg-workspace-rail-tile-active",
    );
  });

  test("keeps every other tile on the neutral tile surface", () => {
    expect(noColorTileClasses(false)).toBe("bg-workspace-rail-tile hover:bg-workspace-rail-tile");
  });
});
