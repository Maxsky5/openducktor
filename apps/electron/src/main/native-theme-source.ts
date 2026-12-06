import { type ThemePreference, themeAppearance } from "@openducktor/contracts";

/** The theme sources that Electron knows. */
export type NativeThemeSource = "system" | "light" | "dark";

/** A window follows the system, or takes the light or dark native look of its theme. */
export const nativeThemeSource = (theme: ThemePreference): NativeThemeSource =>
  theme === "system" ? "system" : themeAppearance(theme);
