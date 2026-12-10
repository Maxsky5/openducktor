import type { CSSProperties } from "react";
import {
  graphemesOf,
  tileForegroundColor,
} from "@openducktor/frontend-core/workspaces/workspace-tile-appearance";

/**
 * Keeps a 3 character abbreviation inside the tile without a cut. The count is in graphemes,
 * because a decomposed accent takes two UTF-16 units but only one tile column. The compact 20 px
 * tile needs a smaller text for each length.
 */
export const tileLabelSizeClass = (label: string, isCompact = false): string => {
  const isLong = graphemesOf(label).length >= 3;
  if (isCompact) return isLong ? "text-[0.4375rem]" : "text-[0.5625rem]";
  return isLong ? "text-[0.625rem]" : "text-xs";
};

/** The opaque color face, with a label color picked by contrast. Carries no active marker. */
export const tileColorFaceStyle = (hex: string): CSSProperties => ({
  backgroundColor: hex,
  color: tileForegroundColor(hex),
});

const NO_COLOR_TILE_CLASSES = {
  active:
    "bg-workspace-rail-tile-active text-workspace-rail-tile-active-foreground hover:bg-workspace-rail-tile-active",
  inactive: "bg-workspace-rail-tile hover:bg-workspace-rail-tile",
} satisfies Record<"active" | "inactive", string>;

/**
 * Theme classes for a tile whose workspace has no picked color. The theme marks the selected tile,
 * so the violet of the brand mark next to it stays unique. The tile surface keeps every other tile
 * neutral.
 */
export const noColorTileClasses = (isActive: boolean): string =>
  NO_COLOR_TILE_CLASSES[isActive ? "active" : "inactive"];
