import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { withAlpha } from "./color-alpha";
import {
  GENERATED_TOKENS_PATH,
  readDesktopThemeColors,
  renderDesktopColorsModule,
} from "../../scripts/desktop-theme-tokens";

describe("desktop color tokens", () => {
  test("match the desktop theme", () => {
    expect(readFileSync(GENERATED_TOKENS_PATH, "utf8")).toBe(
      renderDesktopColorsModule(readDesktopThemeColors()),
    );
  });

  test("resolve brand and surface colors to sRGB", () => {
    const colors = readDesktopThemeColors();
    expect(colors.light.primary).toBe("#5100ff");
    expect(colors.light.card).toBe("#ffffff");
    expect(colors.dark.background).toMatch(/^#[0-9a-f]{6}$/);
    expect(colors.light.selectedSurface).toMatch(/^#[0-9a-f]{8}$/);
  });

  // The theme builds at app launch and takes an opacity of many tokens, so a token that withAlpha
  // refuses would stop the app before its first screen.
  test("take an opacity in every theme", () => {
    const colors = readDesktopThemeColors();
    for (const scheme of [colors.light, colors.dark, colors.midnight]) {
      for (const color of Object.values(scheme)) {
        expect(() => withAlpha(color, 0.5)).not.toThrow();
      }
    }
  });
});
