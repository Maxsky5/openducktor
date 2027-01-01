import type { FlashListRef } from "@shopify/flash-list";
import { type RefObject, useCallback, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "react-native-reanimated";
import type { GlideHandle } from "./glide-view";
import {
  createFoldMotionStarter,
  type FoldMotion,
  type FoldMotionList,
  foldMotion,
  followPivots,
} from "./transcript-fold-motion";
import { isAtTranscriptBottom } from "./transcript-follow";
import { readTranscriptGrowth, readTranscriptTail, type TranscriptTail } from "./transcript-growth";
import type {
  TranscriptListItem,
  TranscriptListItems,
  TranscriptListKind,
} from "./transcript-list-items";

/**
 * Moves the rows of a list when the list changes its layout. `motions` are the fold motions that
 * run, which the cells read. `foldList` moves them for a row that
 * opens or folds. `onCommitLayout` runs in each commit of the list layout: new content at the
 * latest message moves the rows above it up at once, so they start from their old place and glide
 * up, as the desktop transcript does.
 */
export const useTranscriptMotion = ({
  kind,
  items,
  listRef,
  itemsRef,
  glide,
  maxGlide,
  moves,
}: {
  kind: TranscriptListKind;
  items: readonly TranscriptListItem[];
  listRef: RefObject<FlashListRef<TranscriptListItem> | null>;
  itemsRef: RefObject<TranscriptListItems | null>;
  glide: RefObject<GlideHandle | null>;
  maxGlide: number;
  /** False for a list out of view and during the slide of its screen. */
  moves: boolean;
}) => {
  const reducedMotion = useReducedMotion();
  const [running, setRunning] = useState<readonly FoldMotion[]>([]);
  const [startMotion] = useState(() => createFoldMotionStarter(setRunning));
  const motions = useMemo(() => followPivots(running, items), [items, running]);
  // The latest rows at the last commit, which tell how far new content moves the rows.
  const tail = useRef<TranscriptTail | null>(null);
  const foldList = useMemo<FoldMotionList>(
    () => ({
      startMotion,
      inverted: kind === "latest",
      keyAt: (index) => itemsRef.current?.items[index]?.key ?? null,
      firstVisibleIndex: () => listRef.current?.computeVisibleIndices().startIndex ?? 0,
      resizeRow: (index, delta) => {
        // The cells already move for this change, so it is no growth of the tail.
        tail.current = null;
        listRef.current?.resizeItem(index, delta);
      },
    }),
    [itemsRef, kind, listRef, startMotion],
  );
  const onCommitLayout = useCallback(() => {
    const list = listRef.current;
    const items = itemsRef.current?.items;
    if (kind !== "latest" || !list || !items) return;
    const layoutOf = (index: number) => list.getLayout(index);
    const previous = tail.current;
    tail.current = readTranscriptTail(items, layoutOf);
    const followsLatest = isAtTranscriptBottom(list.getAbsoluteLastScrollOffset());
    if (!previous || !moves || reducedMotion || !followsLatest) return;
    const growth = readTranscriptGrowth(previous, items, layoutOf);
    if (!growth) return;
    if (growth.tail > 0) glide.current?.glideFrom(Math.min(growth.tail, maxGlide));
    if (!growth.above) return;
    // A row over the latest row, such as "Worked for", moves only the rows over it.
    startMotion(
      foldMotion({
        pivot: growth.above.index,
        pivotKey: previous.aboveKey,
        inverted: true,
        latestRowInView: true,
        delta: growth.above.inserted,
      }),
    );
  }, [glide, itemsRef, kind, listRef, maxGlide, moves, reducedMotion, startMotion]);
  return { motions, foldList, onCommitLayout };
};
