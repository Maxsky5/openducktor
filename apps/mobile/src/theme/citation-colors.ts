import { mixColors } from "./color-alpha";

type CitationColorTheme = { scheme: "light" | "dark"; desktop: { primary: string } };

/**
 * The accent of quotes, as the desktop `--citation-accent`: the primary color, lighter on dark
 * surfaces so the quote bar and the chip icon stay visible.
 */
export const citationAccent = ({ scheme, desktop }: CitationColorTheme): string =>
  scheme === "dark" ? mixColors(desktop.primary, "#ffffff", 0.45) : desktop.primary;
