import type { Theme } from "@openducktor/contracts";

const THEME_CLASS_NAMES = ["light", "dark", "midnight"] as const;

/** Midnight keeps the `dark` class, so the `dark:` styles apply, and its tokens override the dark tokens. */
const THEME_CLASSES = {
  light: ["light"],
  dark: ["dark"],
  midnight: ["dark", "midnight"],
} as const satisfies Record<Theme, readonly string[]>;

export const readDocumentTheme = (): Theme => {
  const { classList } = document.documentElement;
  if (classList.contains("midnight")) return "midnight";
  return classList.contains("dark") ? "dark" : "light";
};

export const applyThemeToDocument = (theme: Theme): void => {
  const root = document.documentElement;
  root.classList.remove(...THEME_CLASS_NAMES);
  root.classList.add(...THEME_CLASSES[theme]);
};
