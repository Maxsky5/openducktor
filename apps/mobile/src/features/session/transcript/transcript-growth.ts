/** The place of a row in the inverted list: its distance from the bottom edge, and its height. */
type RowLayout = { readonly y: number; readonly height: number };

/** The latest row and the row above it, where the last commit of the list put them. */
export type TranscriptTail = {
  readonly lastKey: string;
  /** The distance from the bottom edge to the top of the latest row. */
  readonly lastTop: number;
  readonly aboveKey: string | null;
  readonly aboveBottom: number;
};

export type TranscriptGrowth = {
  /** How far the latest row moved up: the height of the rows under it, and its own growth. */
  readonly tail: number;
  /** The height of the rows that came between the latest row and the row above it. */
  readonly inserted: number;
  /** The index of the row above the inserted rows, or null when no row came there. */
  readonly aboveIndex: number | null;
};

type Items = readonly { readonly key: string }[];
type LayoutOf = (index: number) => RowLayout | undefined;

/** The first item of an inverted list is its bottom edge. */
const LATEST_ROW = 1;
/** Movement that the eye does not see. */
const MIN_GROWTH = 0.5;

export const readTranscriptTail = (items: Items, layoutOf: LayoutOf): TranscriptTail | null => {
  const last = items[LATEST_ROW];
  const lastLayout = layoutOf(LATEST_ROW);
  if (!last || !lastLayout) return null;
  const above = items[LATEST_ROW + 1];
  const aboveLayout = above && layoutOf(LATEST_ROW + 1);
  return {
    lastKey: last.key,
    lastTop: lastLayout.y + lastLayout.height,
    aboveKey: aboveLayout ? above.key : null,
    aboveBottom: aboveLayout?.y ?? 0,
  };
};

/**
 * How far new content at the latest message moved the rows that `previous` saw, or null when it
 * moved none up. Only the two latest rows count, so rows that the list measures later, earlier
 * pages, and changes far up give no growth, and the cost does not depend on the transcript.
 */
export const readTranscriptGrowth = (
  previous: TranscriptTail,
  items: Items,
  layoutOf: LayoutOf,
): TranscriptGrowth | null => {
  const lastIndex = items.findIndex((item) => item.key === previous.lastKey);
  const aboveIndex =
    previous.aboveKey === null
      ? -1
      : items.findIndex((item, index) => index > lastIndex && item.key === previous.aboveKey);
  const last = lastIndex < 0 ? undefined : layoutOf(lastIndex);
  const above = aboveIndex < 0 ? undefined : layoutOf(aboveIndex);
  const aboveMoved = above ? above.y - previous.aboveBottom : null;
  // A long answer that splits into parts changes the key of its row. The row above still tells.
  const tail = last ? last.y + last.height - previous.lastTop : aboveMoved;
  if (tail === null) return null;
  const inserted = last && aboveMoved !== null ? aboveMoved - tail : 0;
  const growth = {
    tail: tail > MIN_GROWTH ? tail : 0,
    inserted: inserted > MIN_GROWTH ? inserted : 0,
    aboveIndex: inserted > MIN_GROWTH ? aboveIndex : null,
  };
  return growth.tail > 0 || growth.inserted > 0 ? growth : null;
};
