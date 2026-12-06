/** The place of a row in the list content, in points. */
export type RowFrame = { top: number; height: number };

/** The part of the list content that shows: the scroll offset and the height of the list. */
export type ListViewport = { offset: number; height: number };

/**
 * The scroll offset that shows the whole row, or null when it shows already. A row above the
 * view goes to its top edge, and a row below it goes to its bottom edge.
 */
export const scrollOffsetToShowRow = (row: RowFrame, viewport: ListViewport): number | null => {
  if (row.top < viewport.offset) return row.top;
  const bottom = row.top + row.height;
  if (bottom > viewport.offset + viewport.height) return bottom - viewport.height;
  return null;
};
