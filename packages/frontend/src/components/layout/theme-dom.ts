import type { Theme } from "@openducktor/contracts";

const THEME_CLASS_NAMES = ["light", "dark", "midnight"] as const;

/** Midnight keeps the `dark` class, so the `dark:` styles apply, and its tokens override the dark tokens. */
const THEME_CLASSES = {
  light: ["light"],
  dark: ["dark"],
  midnight: ["dark", "midnight"],
} as const satisfies Record<Theme, readonly string[]>;

export const readDocumentTheme = (fallback: Theme): Theme => {
  if (globalThis.document === undefined) {
    return fallback;
  }

  const root = document.documentElement;
  if (root.classList.contains("midnight")) {
    return "midnight";
  }
  if (root.classList.contains("dark")) {
    return "dark";
  }
  if (root.classList.contains("light")) {
    return "light";
  }

  return fallback;
};

export const applyThemeToDocument = (theme: Theme): void => {
  if (globalThis.document === undefined) {
    return;
  }

  const root = document.documentElement;
  root.classList.remove(...THEME_CLASS_NAMES);
  root.classList.add(...THEME_CLASSES[theme]);
};
