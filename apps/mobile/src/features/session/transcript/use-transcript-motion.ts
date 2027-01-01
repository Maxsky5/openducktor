import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import type { FlashListRef } from "@shopify/flash-list";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useReducedMotion } from "react-native-reanimated";
import type { GlideHandle } from "./glide-view";
import {
  createFoldMotionController,
  FOLD_MOTION_END_MS,
  type FoldMotion,
  type FoldMotionController,
  type FoldMotionList,
  foldMotion,
} from "./transcript-fold-motion";
import { isAtTranscriptBottom } from "./transcript-follow";
import { readTranscriptGrowth, readTranscriptTail, type TranscriptTail } from "./transcript-growth";
import type {
  TranscriptListItem,
  TranscriptListItems,
  TranscriptListKind,
} from "./transcript-list-items";

/** Two frames, in which Reanimated removes the layout animation of the cells. */
const FOLD_RELEASE_MS = 34;

type Fold = {
  /** The motion that runs, or null while the cells drop its layout animation. */
  motion: FoldMotion | null;
  rows: readonly AgentChatTranscriptRow[];
};

/**
 * The fold motion of a list, and the rows that the list shows. The rows that open or fold move the
 * cells of the list with a FLIP motion. New rows wait for its end: each of its frames mounts the
 * newest tree, also between two commits of the list, so a row that comes during the motion would
 * show at a wrong place for a frame. They also wait for the render after it, where the cells drop
 * its layout animation. A motion that starts in that render would show its start offsets late.
 */
export const useTranscriptFold = (rows: readonly AgentChatTranscriptRow[]) => {
  const [fold, setFold] = useState<Fold | null>(null);
  const listRows = fold?.rows ?? rows;
  const shownRows = useRef(listRows);
  useLayoutEffect(() => {
    shownRows.current = listRows;
  }, [listRows]);
  const [foldMotions] = useState(() =>
    createFoldMotionController((update) =>
      setFold((current) => {
        const running = current?.motion ?? null;
        const motion = update(running);
        return motion === running ? current : { motion, rows: current?.rows ?? shownRows.current };
      }),
    ),
  );
  const motion = fold?.motion ?? null;
  // The cells mounted their start offsets in the commit before this effect, so the next frame
  // runs the motion.
  useEffect(() => {
    if (motion?.phase !== "start") return;
    const { id } = motion;
    const frame = requestAnimationFrame(() => foldMotions.advance(id));
    return () => cancelAnimationFrame(frame);
  }, [foldMotions, motion]);
  const ended = fold !== null && motion === null;
  useEffect(() => {
    if (!ended) return;
    const release = setTimeout(
      () => setFold((current) => (current?.motion ? current : null)),
      FOLD_RELEASE_MS,
    );
    return () => clearTimeout(release);
  }, [ended]);
  return { listRows, foldMotion: motion, foldMotions };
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
      firstVisibleIndex: () => listRef.current?.computeVisibleIndices().startIndex ?? 0,
      resizeRow: (index, delta) => {
        // The cells already move for this change, so it is no growth of the tail.
        tail.current = null;
        listRef.current?.resizeItem(index, delta);
      },
    }),
    [foldMotions, kind, listRef],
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
        id: foldMotions.nextId(),
        pivot: growth.aboveIndex,
        inverted: true,
        latestRowInView: true,
        delta: growth.inserted,
      }),
      FOLD_MOTION_END_MS,
    );
  }, [foldMotions, glide, itemsRef, kind, listRef, maxGlide, moves, reducedMotion]);
  return { foldList, onCommitLayout };
};
