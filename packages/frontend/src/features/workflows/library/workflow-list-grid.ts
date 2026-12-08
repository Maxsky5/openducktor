/**
 * The columns of the header and of every row of the Workflows list, so they line up. On a narrow
 * page the name keeps its room, and the other columns get narrower. The last column holds Publish
 * and the row menu. A narrow table shows Publish as an icon and has narrower gaps, so the name and
 * the full status keep their room. The Repositories column shows only on a host that serves the
 * shared files of a checkout.
 */
export const WORKFLOW_LIST_GRID = {
  plain:
    "grid grid-cols-[minmax(14rem,1fr)_minmax(0,14rem)_minmax(0,8rem)_4.5rem] items-center gap-x-4 @min-[60rem]/workflow-table:grid-cols-[minmax(14rem,1fr)_minmax(0,14rem)_minmax(0,10rem)_8rem] @min-[60rem]/workflow-table:gap-x-6",
  repository:
    "grid grid-cols-[minmax(14rem,1fr)_minmax(0,11rem)_minmax(0,8rem)_minmax(0,9.5rem)_4.5rem] items-center gap-x-3 @min-[60rem]/workflow-table:grid-cols-[minmax(14rem,1fr)_minmax(0,11rem)_minmax(0,9rem)_9.5rem_8rem] @min-[60rem]/workflow-table:gap-x-4",
} as const;

/** The padding and the hover of a row. */
export const WORKFLOW_LIST_ROW = "relative px-4 py-3 transition-colors hover:bg-accent/50";

/** A workspace tile on a card: an edge in place of the shadow, so a tile without a color shows. */
export const WORKSPACE_TILE_ON_CARD = "shadow-none ring-1 ring-border ring-inset";
