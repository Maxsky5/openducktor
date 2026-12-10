import { WORKSPACE_TILE_COLOR_PATTERN } from "@openducktor/contracts";

export type WorkspaceTilePaletteEntry = {
  id: string;
  label: string;
  hex: string;
};

/**
 * Ten hues that stay apart from each other at the size of a tile. They are Tailwind accent values,
 * level 500 except for violet, which uses level 600 so that every entry keeps a contrast ratio of at
 * least 4.5 against the label color that `tileForegroundColor` picks for it. A saved color outside
 * this list stays valid and shows as a custom color.
 */
export const WORKSPACE_TILE_PALETTE: readonly WorkspaceTilePaletteEntry[] = [
  { id: "red", label: "Red", hex: "#ef4444" },
  { id: "orange", label: "Orange", hex: "#f97316" },
  { id: "amber", label: "Amber", hex: "#f59e0b" },
  { id: "green", label: "Green", hex: "#22c55e" },
  { id: "teal", label: "Teal", hex: "#14b8a6" },
  { id: "sky", label: "Sky", hex: "#0ea5e9" },
  { id: "blue", label: "Blue", hex: "#3b82f6" },
  { id: "violet", label: "Violet", hex: "#7c3aed" },
  { id: "fuchsia", label: "Fuchsia", hex: "#d946ef" },
  { id: "slate", label: "Slate", hex: "#64748b" },
];

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Counts what a reader sees rather than UTF-16 code units, so a decomposed accent stays one
 * character and a letter outside the basic plane is never cut in half.
 */
const graphemesOf = (text: string): string[] =>
  [...GRAPHEME_SEGMENTER.segment(text)].map(({ segment }) => segment);

const firstGraphemes = (text: string, count: number): string =>
  graphemesOf(text).slice(0, count).join("");

export const deriveWorkspaceInitials = (workspaceName: string): string => {
  const trimmedName = workspaceName.trim();
  if (!trimmedName) {
    return "?";
  }

  // Split on anything that is not a letter, a digit or a combining mark, so `Équipe Mobile` keeps
  // its leading `É` whether the accent is precomposed or decomposed, and `_alpha` drops its
  // leading underscore. macOS reports directory names decomposed, and a workspace name often
  // starts life as a directory name.
  const segments = trimmedName
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .reduce<string[]>((nextSegments, segment) => {
      const trimmedSegment = segment.trim();
      if (trimmedSegment.length > 0) {
        nextSegments.push(trimmedSegment);
      }
      return nextSegments;
    }, []);

  if (segments.length >= 2) {
    return `${firstGraphemes(segments[0] ?? "", 1)}${firstGraphemes(segments[1] ?? "", 1)}`.toUpperCase();
  }

  return firstGraphemes(segments[0] ?? trimmedName, 2).toUpperCase();
};

/** The text of a tile: the abbreviation, or the initials of the name when it is blank or unset. */
export const workspaceTileLabel = (
  abbreviation: string | null | undefined,
  workspaceName: string,
): string => abbreviation?.trim() || deriveWorkspaceInitials(workspaceName);

/** A tile label of 3 characters needs a smaller text to fit the tile. */
export const isLongTileLabel = (label: string): boolean => graphemesOf(label).length >= 3;

/**
 * What a user typed as a tile color:
 * - `empty`: nothing yet.
 * - `partial`: only hex digits, but fewer than 6, so the user may still be typing.
 * - `invalid`: a character that is not a hex digit, or more than 6 digits.
 * - `valid`: a full value, in the lowercase `#rrggbb` form that the contracts accept.
 *
 * A leading `#` and surrounding spaces are optional. A typo never resolves to a nearest color.
 */
export type HexInput =
  | { kind: "empty" }
  | { kind: "partial" }
  | { kind: "invalid" }
  | { kind: "valid"; hex: string };

export const parseHexInput = (raw: string): HexInput => {
  const digits = raw.trim().replace(/^#/, "");
  if (digits === "") return { kind: "empty" };
  const hex = `#${digits.toLowerCase()}`;
  if (WORKSPACE_TILE_COLOR_PATTERN.test(hex)) return { kind: "valid", hex };
  return /^[0-9a-f]{1,5}$/i.test(digits) ? { kind: "partial" } : { kind: "invalid" };
};

/** The kind of a tile color: no color, a palette entry, or a custom hex value. */
export type TileColorChoice =
  | { kind: "none" }
  | { kind: "palette"; entry: WorkspaceTilePaletteEntry }
  | { kind: "custom"; hex: string };

export const tileColorChoiceOf = (hex: string | null): TileColorChoice => {
  if (hex === null) return { kind: "none" };
  const entry = WORKSPACE_TILE_PALETTE.find((candidate) => candidate.hex === hex);
  return entry ? { kind: "palette", entry } : { kind: "custom", hex };
};

type RgbChannels = { red: number; green: number; blue: number };

const hexToRgb = (hex: string): RgbChannels => ({
  red: Number.parseInt(hex.slice(1, 3), 16),
  green: Number.parseInt(hex.slice(3, 5), 16),
  blue: Number.parseInt(hex.slice(5, 7), 16),
});

// Pure black and pure white are the candidates because one of the two always reaches at least a
// 4.5 contrast ratio against any opaque RGB color. A softer dark, such as slate 900, leaves a band
// of mid grays that clears neither candidate.
const LIGHT_TILE_FOREGROUND = "#ffffff";
const DARK_TILE_FOREGROUND = "#000000";

const relativeLuminance = (hex: string): number => {
  const { red, green, blue } = hexToRgb(hex);
  const channel = (value: number): number => {
    const normalized = value / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
};

const contrastRatio = (left: string, right: string): number => {
  const leftLuminance = relativeLuminance(left);
  const rightLuminance = relativeLuminance(right);
  const lighter = Math.max(leftLuminance, rightLuminance);
  const darker = Math.min(leftLuminance, rightLuminance);
  return (lighter + 0.05) / (darker + 0.05);
};

/** Picks the text color that reaches the higher contrast ratio against the given tile color. */
export const tileForegroundColor = (hex: string): string =>
  contrastRatio(hex, LIGHT_TILE_FOREGROUND) >= contrastRatio(hex, DARK_TILE_FOREGROUND)
    ? LIGHT_TILE_FOREGROUND
    : DARK_TILE_FOREGROUND;
