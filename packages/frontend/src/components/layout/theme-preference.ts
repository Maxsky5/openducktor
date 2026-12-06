import type { Theme, ThemePreference } from "@openducktor/contracts";

/** The light or dark mode of a theme, for a library that knows only these two modes. */
export type ThemeAppearance = "light" | "dark";

export const THEME_PREFERENCE_LABELS = {
  system: "System default",
  light: "Light",
  dark: "Dark",
  midnight: "Midnight",
} satisfies Record<ThemePreference, string>;

const DARK_APPEARANCE_QUERY = "(prefers-color-scheme: dark)";

const systemAppearanceQuery = (): MediaQueryList | null => {
  if (globalThis.matchMedia === undefined) {
    return null;
  }

  return globalThis.matchMedia(DARK_APPEARANCE_QUERY);
};

export const readSystemAppearance = (): ThemeAppearance =>
  systemAppearanceQuery()?.matches === true ? "dark" : "light";

export const subscribeToSystemAppearance = (
  onChange: (appearance: ThemeAppearance) => void,
): (() => void) => {
  const query = systemAppearanceQuery();
  if (query === null) {
    return () => {};
  }

  const handleChange = (event: MediaQueryListEvent): void => {
    onChange(event.matches ? "dark" : "light");
  };

  query.addEventListener("change", handleChange);
  return () => {
    query.removeEventListener("change", handleChange);
  };
};

export const resolveThemePreference = (
  preference: ThemePreference,
  systemAppearance: ThemeAppearance,
): Theme => (preference === "system" ? systemAppearance : preference);
