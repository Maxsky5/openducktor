import { mixColors, withAlpha } from "./color-alpha";

type CitationColorTheme = { scheme: "light" | "dark"; desktop: { primary: string } };

/**
 * The accent of quotes, as the desktop `--citation-accent`: the primary color, lighter on dark
 * surfaces so the quote bar and the passage mark stay visible.
 */
export const citationAccent = ({ scheme, desktop }: CitationColorTheme): string =>
  scheme === "dark" ? mixColors(desktop.primary, "#ffffff", 0.45) : desktop.primary;

/** The wash of a cited passage that the reader opened, as the desktop `--citation-mark`. */
export const citationMark = (theme: CitationColorTheme): string =>
  withAlpha(citationAccent(theme), theme.scheme === "dark" ? 0.24 : 0.16);
