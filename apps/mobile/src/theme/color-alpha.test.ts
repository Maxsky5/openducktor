import { describe, expect, test } from "bun:test";
import { hexColorToArgbInt, withAlpha } from "./color-alpha";

describe("withAlpha", () => {
  test("gives an opaque color the opacity", () => {
    expect(withAlpha("#5100ff", 0.25)).toBe("#5100ff40");
    expect(withAlpha("#F1F5F9", 0.7)).toBe("#F1F5F9b3");
    expect(withAlpha("#0a101e", 0)).toBe("#0a101e00");
    expect(withAlpha("#0a101e", 1)).toBe("#0a101eff");
  });

  test("keeps the share of the alpha that a color has already", () => {
    expect(withAlpha("#001b3180", 0.4)).toBe("#001b3133");
    expect(withAlpha("#ffffff17", 0.5)).toBe("#ffffff0c");
  });

  test("refuses a color that is not hex", () => {
    expect(() => withAlpha("rgba(81, 0, 255, 0.5)", 0.5)).toThrow(
      "withAlpha needs a #rrggbb or #rrggbbaa color",
    );
  });

  test("refuses an opacity outside 0 to 1", () => {
    expect(() => withAlpha("#5100ff", 1.5)).toThrow("withAlpha needs an opacity from 0 to 1");
  });
});

describe("hexColorToArgbInt", () => {
  test("converts #rrggbb and #rrggbbaa to signed 32-bit ARGB", () => {
    expect(hexColorToArgbInt("#7c3aed")).toBe((0xff << 24) | 0x7c3aed);
    expect(hexColorToArgbInt("#7c3aed80")).toBe((0x80 << 24) | 0x7c3aed);
    expect(hexColorToArgbInt("#00000000")).toBe(0);
    expect(hexColorToArgbInt("#12345640")).toBe(0x40123456);
  });

  test("refuses non-hex colors", () => {
    expect(() => hexColorToArgbInt("rgb(0, 0, 0)")).toThrow("needs a #rrggbb or #rrggbbaa");
  });
});
