/// <reference types="bun-types" />
// Builds the mobile color tokens from the desktop theme, so both apps keep one color source.
// React Native has no `oklch()`, `color-mix()`, or `var()`, so this script resolves each token to sRGB.
// Run `bun run scripts/desktop-theme-tokens.ts` after a change to packages/theme/src/tokens.css.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { colorResolver, type Declarations, readBlock, toHex } from "@openducktor/theme/colors";
import { readThemeDeclarations, TOKENS_FILE } from "@openducktor/theme/blocks";

/** Desktop custom properties that the mobile theme uses, without the leading `--`. */
const DESKTOP_TOKEN_NAMES = [
  "background",
  "foreground",
  "card",
  "raised",
  "card-foreground",
  "board-card",
  "board-card-border",
  "board-action",
  "board-action-foreground",
  "board-action-secondary",
  "board-action-secondary-foreground",
  "board-action-secondary-border",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "status-running",
  "status-running-foreground",
  "selected-surface",
  "selected-accent",
  "selected-control",
  "selected-control-foreground",
  "segmented-selected",
  "segmented-selected-foreground",
  "switch-checked",
  "switch-thumb",
  "chat-background",
  "chat-surface",
  "transcript-file-link-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "destructive-foreground",
  "destructive-fill",
  "destructive-surface",
  "destructive-surface-foreground",
  "destructive-border",
  "destructive-muted",
  "destructive-accent",
  "rejected-surface",
  "rejected-surface-foreground",
  "rejected-border",
  "rejected-muted",
  "success-surface",
  "success-surface-foreground",
  "success-border",
  "success-muted",
  "success-accent",
  "success-icon",
  "warning-surface",
  "warning-surface-foreground",
  "warning-border",
  "warning-surface-selected",
  "warning-muted",
  "warning-accent",
  "info-surface",
  "info-surface-foreground",
  "info-border",
  "info-surface-selected",
  "info-muted",
  "info-accent",
  "pending-surface",
  "pending-surface-foreground",
  "pending-border",
  "pending-muted",
  "pending-accent",
  "cancelled-surface",
  "cancelled-surface-foreground",
  "cancelled-border",
  "cancelled-muted",
  "cancelled-accent",
  "border",
  "input",
  "ring",
  "sidebar",
  "sidebar-foreground",
  "sidebar-border",
  "sidebar-accent-foreground",
  "sidebar-muted-foreground",
  "sidebar-read-foreground",
  "status-read",
  "status-unread",
  "status-input-read",
  "status-input-unread",
  "studio-chrome",
  "studio-chrome-foreground",
  "odt-runtime-accent-opencode",
  "odt-runtime-accent-codex",
  "odt-runtime-accent-claude",
  "odt-runtime-accent-antigravity",
  "terminal-surface",
  "terminal-panel",
  "terminal-border",
  "terminal-foreground",
  "terminal-muted",
  "terminal-selection",
  "terminal-selection-inactive",
  "workspace-rail-tile",
  "markdown-bullet",
  "inline-code-foreground",
  "inline-code-background",
  "workspace-rail-tile-active",
  "workspace-rail-tile-active-foreground",
  "warning-ring",
  "pending-ring",
  "cancelled-ring",
  "review-surface",
  "review-border",
  "review-muted",
  "review-accent",
  "neutral-badge",
  "neutral-badge-border",
  "neutral-badge-foreground",
  "info-badge",
  "info-badge-border",
  "info-badge-foreground",
  "success-badge",
  "success-badge-border",
  "success-badge-foreground",
  "warning-badge",
  "warning-badge-border",
  "warning-badge-foreground",
  "destructive-badge",
  "destructive-badge-border",
  "destructive-badge-foreground",
  "pending-badge",
  "pending-badge-border",
  "pending-badge-foreground",
  "review-badge",
  "review-badge-border",
  "review-badge-foreground",
  "approval-badge",
  "approval-badge-border",
  "approval-badge-foreground",
  "approval-surface",
  "approval-border",
  "approval-muted",
  "approval-accent",
  "destructive-tint",
  "rejected-tint",
  "success-tint",
  "info-tint",
  "warning-tint",
  "pending-tint",
  "cancelled-tint",
  "attention",
  "attention-foreground",
  "attention-border",
  "warning-read-foreground",
  "solid-foreground",
  "solid-success",
  "solid-info",
  "solid-warning",
  "solid-warning-foreground",
  "running-card-border",
  "running-card-glow",
  "running-chip",
  "running-chip-foreground",
  "running-chip-border",
  "running-chip-status",
] as const;

/** Tailwind palette families and shades that desktop badges and lanes use. */
const PALETTE_FAMILIES = [
  "slate",
  "zinc",
  "neutral",
  "violet",
  "sky",
  "amber",
  "rose",
  "emerald",
  "orange",
  "indigo",
  "cyan",
  "green",
  "blue",
  "red",
  "purple",
  "teal",
  "yellow",
] as const;
const PALETTE_SHADES = [
  "50",
  "100",
  "200",
  "300",
  "400",
  "500",
  "600",
  "700",
  "800",
  "900",
  "950",
] as const;

const camelCase = (name: string) =>
  name.replace(/-([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase());

/** The strength of the fill and of the 800 edge of a colored chip, from 0 to 1. */
type ChipRecipe = { fill: number; edge: number };

export type DesktopThemeColors = {
  light: Record<string, string>;
  dark: Record<string, string>;
  midnight: Record<string, string>;
  /** `--chip-fill` and `--chip-edge` of each dark theme. */
  chips: { dark: ChipRecipe; midnight: ChipRecipe };
  palette: Record<string, string>;
};

/** A percentage token, such as `--chip-fill: 25%`, as a share from 0 to 1. */
const readShare = (declarations: Declarations, name: string): number => {
  const value = declarations.get(name);
  const match = value?.match(/^(\d+(?:\.\d+)?)%$/);
  if (!match) throw new Error(`Set --${name} to a percentage in tokens.css. It is ${value}.`);
  return Number(match[1]) / 100;
};

const readChipRecipe = (declarations: Declarations): ChipRecipe => ({
  fill: readShare(declarations, "chip-fill"),
  edge: readShare(declarations, "chip-edge"),
});

/** Resolves the mobile token set from the desktop theme and the Tailwind palette. */
const resolveDesktopThemeColors = (themeCss: string, paletteCss: string): DesktopThemeColors => {
  const palette = readBlock(paletteCss, /@theme default \{/);
  const { light, dark, midnight } = readThemeDeclarations(themeCss);
  const build = (declarations: Declarations) => {
    const resolveVariable = colorResolver(declarations, palette);
    return Object.fromEntries(
      DESKTOP_TOKEN_NAMES.map((name) => [camelCase(name), toHex(resolveVariable(name))]),
    );
  };
  const resolvePalette = colorResolver(palette);
  return {
    light: build(light),
    dark: build(dark),
    midnight: build(midnight),
    chips: { dark: readChipRecipe(dark), midnight: readChipRecipe(midnight) },
    palette: Object.fromEntries(
      PALETTE_FAMILIES.flatMap((family) =>
        PALETTE_SHADES.map((shade) => [
          `${family}${shade}`,
          toHex(resolvePalette(`color-${family}-${shade}`)),
        ]),
      ),
    ),
  };
};

const repositoryRoot = resolve(import.meta.dir, "../../..");
const TAILWIND_PALETTE_PATH = resolve(
  repositoryRoot,
  "packages/frontend/node_modules/tailwindcss/theme.css",
);
export const GENERATED_TOKENS_PATH = resolve(import.meta.dir, "../src/theme/desktop-colors.ts");

export const renderDesktopColorsModule = (colors: DesktopThemeColors): string => {
  const record = (values: Record<string, string>) =>
    Object.entries(values)
      .map(([name, value]) => `    ${name}: "${value}",`)
      .join("\n");
  return [
    "// Generated by scripts/desktop-theme-tokens.ts from packages/theme/src/tokens.css.",
    "// Do not edit. Run `bun run scripts/desktop-theme-tokens.ts` in apps/mobile after a desktop theme change.",
    "export const desktopColors = {",
    "  light: {",
    record(colors.light),
    "  },",
    "  dark: {",
    record(colors.dark),
    "  },",
    "  midnight: {",
    record(colors.midnight),
    "  },",
    "} as const;",
    "",
    "/** The fill and the 800 edge of a colored chip in each dark theme, from `--chip-fill` and `--chip-edge`. */",
    "export const desktopChipRecipes = {",
    `  dark: { fill: ${colors.chips.dark.fill}, edge: ${colors.chips.dark.edge} },`,
    `  midnight: { fill: ${colors.chips.midnight.fill}, edge: ${colors.chips.midnight.edge} },`,
    "} as const;",
    "",
    "export const paletteColors = {",
    record(colors.palette).replace(/^ {4}/gm, "  "),
    "} as const;",
    "",
  ].join("\n");
};

export const readDesktopThemeColors = (): DesktopThemeColors =>
  resolveDesktopThemeColors(
    readFileSync(TOKENS_FILE, "utf8"),
    readFileSync(TAILWIND_PALETTE_PATH, "utf8"),
  );

if (import.meta.main) {
  writeFileSync(GENERATED_TOKENS_PATH, renderDesktopColorsModule(readDesktopThemeColors()));
  console.info(`Wrote ${GENERATED_TOKENS_PATH}`);
}
