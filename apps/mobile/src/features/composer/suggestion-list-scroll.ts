/** The place of a row in the list content, in points. */
export type RowFrame = { top: number; height: number };

/** The part of the list content that shows: the scroll offset and the height of the list. */
export type ListViewport = { offset: number; height: number };

/** Show as much of the row as fits, starting with its name at large text sizes. */
export const scrollOffsetToShowRow = (
  row: RowFrame,
  viewport: ListViewport,
  index: number,
): number | null => {
  if (viewport.height === 0) return null;
  const bottom = row.top + row.height;
  // Keep the whole notice above the first match when both fit. Otherwise show the match.
  if (index === 0) {
    const top = bottom <= viewport.height ? 0 : row.top;
    return top === viewport.offset ? null : top;
  }
  if (row.top === viewport.offset) return null;
  if (row.top < viewport.offset || row.height > viewport.height) return row.top;
  if (bottom > viewport.offset + viewport.height) return bottom - viewport.height;
  return null;
};
