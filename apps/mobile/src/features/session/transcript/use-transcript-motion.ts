import type { FlashListRef } from "@shopify/flash-list";
import { type RefObject, useCallback, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "react-native-reanimated";
import type { GlideHandle } from "./glide-view";
import {
  createFoldMotionController,
  type FoldMotion,
  type FoldMotionController,
  type FoldMotionList,
  foldMotion,
  followPivot,
} from "./transcript-fold-motion";
import { isAtTranscriptBottom } from "./transcript-follow";
import { readTranscriptGrowth, readTranscriptTail, type TranscriptTail } from "./transcript-growth";
import type {
  TranscriptListItem,
  TranscriptListItems,
  TranscriptListKind,
} from "./transcript-list-items";

/** The fold motions of a list that run, and the way to start one. */
export const useListFoldMotions = (items: readonly TranscriptListItem[]) => {
  const [running, setRunning] = useState<readonly FoldMotion[]>([]);
  const [foldMotions] = useState(() => createFoldMotionController(setRunning));
  // A row that comes during a motion moves its pivot to another index.
  const motions = useMemo(
    () => running.flatMap((motion) => followPivot(motion, items) ?? []),
    [items, running],
  );
  return { motions, foldMotions };
};

/**
 * Moves the rows of a list when the list changes its layout. `foldList` moves them for a row that
 * opens or folds. `onCommitLayout` runs in each commit of the list layout: new content at the
 * latest message moves the rows above it up at once, so they start from their old place and glide
 * up, as the desktop transcript does.
 */
export const useTranscriptMotion = ({
  kind,
  listRef,
  itemsRef,
  glide,
  foldMotions,
  maxGlide,
  moves,
}: {
  kind: TranscriptListKind;
  listRef: RefObject<FlashListRef<TranscriptListItem> | null>;
  itemsRef: RefObject<TranscriptListItems | null>;
  glide: RefObject<GlideHandle | null>;
  foldMotions: FoldMotionController;
  maxGlide: number;
  /** False for a list out of view and during the slide of its screen. */
  moves: boolean;
}) => {
  const reducedMotion = useReducedMotion();
  // The latest rows at the last commit, which tell how far new content moves the rows.
  const tail = useRef<TranscriptTail | null>(null);
  const foldList = useMemo<FoldMotionList>(
    () => ({
      motions: foldMotions,
      inverted: kind === "latest",
      keyAt: (index) => itemsRef.current?.items[index]?.key ?? null,
      firstVisibleIndex: () => listRef.current?.computeVisibleIndices().startIndex ?? 0,
      resizeRow: (index, delta) => {
        // The cells already move for this change, so it is no growth of the tail.
        tail.current = null;
        listRef.current?.resizeItem(index, delta);
      },
    }),
    [foldMotions, itemsRef, kind, listRef],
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
    if (growth.aboveIndex === null) return;
    // A row over the latest row, such as "Worked for", moves only the rows over it.
    foldMotions.start(
      foldMotion({
        pivot: growth.aboveIndex,
        pivotKey: items[growth.aboveIndex]?.key ?? null,
        inverted: true,
        latestRowInView: true,
        delta: growth.inserted,
      }),
    );
  }, [foldMotions, glide, itemsRef, kind, listRef, maxGlide, moves, reducedMotion]);
  return { foldList, onCommitLayout };
};
