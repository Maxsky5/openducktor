import { type RefObject, useLayoutEffect, useMemo, useRef } from "react";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import { prefersReducedMotion } from "@/components/ui/motion";
import {
  ENTRY_KEYFRAMES,
  ENTRY_TIMING,
  type TranscriptSlideController,
  type TranscriptSlideElements,
} from "./agent-chat-transcript-slide-controller";
import { readMountedRows } from "./agent-chat-window-shared";

/** The rows of the transcript of a session that the hook saw at its last commit. */
type KnownRows = {
  sessionKey: string | null;
  isGrouped: boolean;
  count: number;
  firstKey: string | null;
  lastKey: string | null;
  keys: Set<string>;
  hasUserRow: boolean;
};

const isUserRow = (row: AgentChatTranscriptRow): boolean =>
  row.kind === "message" && row.message.role === "user";
const hasUserRow = (known: KnownRows | null): boolean => known?.hasUserRow ?? false;

export type TailOpenToolRun = {
  runKey: string;
  callCount: number;
};

type EnteringRows = {
  /**
   * "append": rows added after the previous final row (autoscroll shifts prior rows up).
   * "inserted-before-tail": a turn duration separator inserted directly above an already-mounted
   * final answer (autoscroll keeps that answer stationary, so the turns container must not slide).
   */
  mode: "append" | "inserted-before-tail";
  keys: readonly string[];
};

type ShownEnteringRows = {
  entering: EnteringRows;
  keys: Set<string>;
};

const NO_ENTERING_ROWS: EnteringRows = { mode: "append", keys: [] };

const ENTRY_FADE_KEYFRAMES: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }];

const enteringRowsBetween = (
  mode: EnteringRows["mode"],
  known: KnownRows,
  rows: readonly AgentChatTranscriptRow[],
  start: number,
  end: number,
): EnteringRows => {
  const keys = rows
    .slice(start, end)
    .map((row) => row.key)
    .filter((key) => !known.keys.has(key));
  return keys.length > 0 ? { mode, keys } : NO_ENTERING_ROWS;
};

/**
 * The rows that a live update added at the end of the transcript. A row that a session load gives,
 * a row of history that the transcript loads above the others, and a row whose message changed its
 * id, such as a sent message that the runtime confirms, are not new.
 */
const readEnteringRows = (
  known: KnownRows | null,
  sessionKey: string | null,
  isGrouped: boolean,
  rows: readonly AgentChatTranscriptRow[],
): EnteringRows => {
  if (!known || known.sessionKey !== sessionKey || known.isGrouped !== isGrouped) {
    return NO_ENTERING_ROWS;
  }
  if (known.count === 0 || rows.length <= known.count) return NO_ENTERING_ROWS;

  // Pure tail append: previous last row stayed at its exact index.
  if (rows[known.count - 1]?.key === known.lastKey) {
    return enteringRowsBetween("append", known, rows, known.count, rows.length);
  }

  // Do not animate history prepended above the previously known start of the transcript.
  if (rows[0]?.key !== known.firstKey) {
    // A history prepend shifts the previous first row to a later index.
    const movedFirstRowForward = rows.some((row, index) => index > 0 && row.key === known.firstKey);
    if (movedFirstRowForward) return NO_ENTERING_ROWS;
    // Allow an in-place first-row id replacement (such as confirming an optimistic user message)
    // while still rejecting a full transcript replacement that shares no prior rows.
    const preservedPriorTranscript =
      known.count === 1 || rows.slice(1).some((row) => known.keys.has(row.key));
    if (!preservedPriorTranscript) return NO_ENTERING_ROWS;
  }

  // Rows inserted before an already-mounted final row (e.g., turn duration separator or a
  // timestamp-ordered tool row arriving after the current tail row).
  if (rows.at(-1)?.key === known.lastKey) {
    return enteringRowsBetween("inserted-before-tail", known, rows, 1, rows.length - 1);
  }

  // Tail append coinciding with an in-place id swap earlier in the transcript (e.g., a streaming
  // assistant message adopting part identity or a confirmed optimistic user message).
  return enteringRowsBetween("append", known, rows, known.count, rows.length);
};

const rememberRows = (
  known: KnownRows | null,
  sessionKey: string | null,
  isGrouped: boolean,
  rows: readonly AgentChatTranscriptRow[],
): KnownRows => {
  // Rows that the transcript appends follow the known rows. Any other change reads all rows again.
  if (
    !known ||
    known.sessionKey !== sessionKey ||
    known.isGrouped !== isGrouped ||
    rows.length < known.count ||
    (known.count > 0 && rows[known.count - 1]?.key !== known.lastKey)
  ) {
    return {
      sessionKey,
      isGrouped,
      count: rows.length,
      firstKey: rows[0]?.key ?? null,
      lastKey: rows.at(-1)?.key ?? null,
      keys: new Set(rows.map((row) => row.key)),
      hasUserRow: rows.some(isUserRow),
    };
  }
  for (let index = known.count; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row) continue;
    known.keys.add(row.key);
    known.hasUserRow ||= isUserRow(row);
  }
  if (known.firstKey === null) {
    known.firstKey = rows[0]?.key ?? null;
  }
  known.count = rows.length;
  known.lastKey = rows.at(-1)?.key ?? null;
  return known;
};

const measureVerticalSpan = (elements: readonly HTMLElement[]): number => {
  const first = elements[0];
  const last = elements.at(-1);
  if (!first || !last) return 0;
  if (first === last) return Math.max(0, first.getBoundingClientRect().height);
  return Math.max(0, last.getBoundingClientRect().bottom - first.getBoundingClientRect().top);
};

const collectUnshownEnteringRows = (
  turns: HTMLElement,
  entering: EnteringRows,
  shownRef: RefObject<ShownEnteringRows>,
): HTMLElement[] => {
  if (entering.keys.length === 0) return [];
  if (shownRef.current.entering !== entering) {
    shownRef.current = { entering, keys: new Set() };
  }
  const shown = shownRef.current.keys;
  const newlyMounted: HTMLElement[] = [];
  for (const key of entering.keys) {
    if (shown.has(key)) continue;
    const row = turns.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(key)}"]`);
    if (!row) continue;
    shown.add(key);
    newlyMounted.push(row);
  }
  return newlyMounted;
};

const collectVisibleRowsAbove = (
  turns: HTMLElement,
  container: HTMLDivElement | null,
  firstInserted: HTMLElement,
  offsetPx: number,
): HTMLElement[] => {
  const mounted = readMountedRows(turns);
  const stopIndex = mounted.indexOf(firstInserted);
  if (stopIndex <= 0) return [];
  const containerTop = container ? container.getBoundingClientRect().top : 0;
  const rowsAbove: HTMLElement[] = [];
  for (let index = 0; index < stopIndex; index += 1) {
    const row = mounted[index];
    if (!row) continue;
    // Include rows currently inside the viewport and rows that just moved past the top edge.
    if (!container || row.getBoundingClientRect().bottom + offsetPx >= containerTop) {
      rowsAbove.push(row);
    }
  }
  return rowsAbove;
};

type UseAgentChatRowEntryMotionInput = {
  sessionKey: string | null;
  isGrouped: boolean;
  rows: readonly AgentChatTranscriptRow[];
  containerRef: RefObject<HTMLDivElement | null>;
  turnsClipRef: RefObject<HTMLDivElement | null> | undefined;
  turnsRef: RefObject<HTMLDivElement | null> | undefined;
  /** The transcript shows the first message before the runtime reports it. */
  hasPendingFirstMessage?: boolean;
  /** The rows in the row window. A new value means that the window mounted other rows. */
  mountedRows: readonly AgentChatTranscriptRow[];
  /** The open tool run at the end of the transcript while it grows below the latest-5 cap. */
  tailOpenRun: TailOpenToolRun | null;
  isPinned: () => boolean;
  isLatestWindow: boolean;
  syncScrollPosition: () => void;
  slideController: TranscriptSlideController;
};

/**
 * Brings the rows that a live update adds in with short motion so autoscroll does not snap
 * existing messages upward. When pinned to an overflowing transcript, slides the turns container
 * via GPU transform (FLIP) while fading entering rows in; otherwise fades and rises entering rows.
 */
export function useAgentChatRowEntryMotion({
  sessionKey,
  isGrouped,
  rows,
  hasPendingFirstMessage = false,
  containerRef,
  turnsClipRef,
  turnsRef,
  mountedRows,
  tailOpenRun,
  isPinned,
  isLatestWindow,
  syncScrollPosition,
  slideController,
}: UseAgentChatRowEntryMotionInput): void {
  const knownRef = useRef<KnownRows | null>(null);
  // The known rows change only after a commit, so a render reads the rows of the last commit.
  // The reported first message takes the place of the pending one, so it does not come in again.
  const entering = useMemo(
    () =>
      hasPendingFirstMessage && !hasUserRow(knownRef.current)
        ? NO_ENTERING_ROWS
        : readEnteringRows(knownRef.current, sessionKey, isGrouped, rows),
    [hasPendingFirstMessage, isGrouped, rows, sessionKey],
  );
  const shownRef = useRef<ShownEnteringRows>({
    entering: NO_ENTERING_ROWS,
    keys: new Set(),
  });
  const previousTailOpenRunRef = useRef<(TailOpenToolRun & { sessionKey: string | null }) | null>(
    null,
  );
  const previousLastRowRef = useRef<{
    sessionKey: string | null;
    isGrouped: boolean;
    row: AgentChatTranscriptRow | null;
    heightPx: number | null;
  } | null>(null);

  useLayoutEffect(() => {
    void sessionKey;
    void isGrouped;
    slideController.reset({
      container: containerRef.current,
      turnsClip: turnsClipRef?.current ?? null,
      turns: turnsRef?.current ?? null,
    });
  }, [containerRef, isGrouped, sessionKey, slideController, turnsClipRef, turnsRef]);

  useLayoutEffect(
    () => () => {
      // Reset refs and active slides when hidden in <Activity> or unmounted so returning to a
      // retained thread never slides background messages or leaves overflow-y: clip stranded.
      slideController.reset({
        container: containerRef.current,
        turnsClip: turnsClipRef?.current ?? null,
        turns: turnsRef?.current ?? null,
      });
      knownRef.current = null;
      previousTailOpenRunRef.current = null;
      previousLastRowRef.current = null;
    },
    [containerRef, slideController, turnsClipRef, turnsRef],
  );

  useLayoutEffect(() => {
    knownRef.current = rememberRows(knownRef.current, sessionKey, isGrouped, rows);
  }, [isGrouped, rows, sessionKey]);

  useLayoutEffect(() => {
    const previousTailRun = previousTailOpenRunRef.current;
    previousTailOpenRunRef.current = tailOpenRun ? { sessionKey, ...tailOpenRun } : null;
    const previousLastRow = previousLastRowRef.current;
    const currentLastRow = rows.at(-1) ?? null;
    // The last commit, when its last row is still the last row.
    const previousTailRow =
      previousLastRow?.sessionKey === sessionKey &&
      previousLastRow.isGrouped === isGrouped &&
      currentLastRow !== null &&
      previousLastRow.row?.key === currentLastRow.key
        ? previousLastRow
        : null;

    const elements: TranscriptSlideElements = {
      container: containerRef.current,
      turnsClip: turnsClipRef?.current ?? null,
      turns: turnsRef?.current ?? null,
    };
    const firstMountedKey = mountedRows[0]?.key ?? null;
    const isFollowingTail = isPinned() && isLatestWindow;
    if (!elements.turns || prefersReducedMotion()) {
      previousLastRowRef.current = {
        sessionKey,
        isGrouped,
        row: currentLastRow,
        heightPx: null,
      };
      slideController.syncBaseline(elements.container, firstMountedKey);
      return;
    }

    const currentLastRowHeightPx =
      isFollowingTail && currentLastRow
        ? (elements.turns
            .querySelector<HTMLElement>(`[data-row-key="${CSS.escape(currentLastRow.key)}"]`)
            ?.getBoundingClientRect().height ?? null)
        : null;
    previousLastRowRef.current = {
      sessionKey,
      isGrouped,
      row: currentLastRow,
      heightPx: currentLastRowHeightPx,
    };

    const newlyMounted = collectUnshownEnteringRows(elements.turns, entering, shownRef);
    if (newlyMounted.length > 0) {
      if (entering.mode === "inserted-before-tail") {
        // Following the bottom keeps the existing answer below this row stationary. Fade the
        // inserted row in place, slide only actual tail growth on the turns container, and shift
        // visible rows above the insertion via GPU transform so they glide upward without snapping.
        for (const row of newlyMounted) {
          row.animate(ENTRY_FADE_KEYFRAMES, ENTRY_TIMING);
        }
        if (!isFollowingTail) {
          slideController.syncBaseline(elements.container, firstMountedKey);
          return;
        }
        syncScrollPosition();
        const insertedSpanPx = measureVerticalSpan(newlyMounted);
        const netGrowthPx = slideController.readGrowthPx(elements.container, firstMountedKey);
        const measuredTailGrowthPx =
          previousTailRow !== null &&
          previousTailRow.heightPx !== null &&
          currentLastRowHeightPx !== null
            ? Math.max(0, currentLastRowHeightPx - previousTailRow.heightPx)
            : 0;
        const rawTailGrowthPx =
          netGrowthPx !== null ? Math.max(0, netGrowthPx - insertedSpanPx) : measuredTailGrowthPx;
        const maxScrollTop = elements.container
          ? Math.max(0, elements.container.scrollHeight - elements.container.clientHeight)
          : 0;
        const effectiveScrollDeltaPx =
          netGrowthPx !== null ? Math.max(0, netGrowthPx) : maxScrollTop;
        const tailSlidePx = Math.min(
          rawTailGrowthPx,
          Math.max(0, effectiveScrollDeltaPx - insertedSpanPx),
        );
        const aboveSlidePx = Math.min(
          insertedSpanPx,
          Math.max(0, effectiveScrollDeltaPx - tailSlidePx),
        );
        const firstInserted = newlyMounted[0];
        const lastInserted = newlyMounted.at(-1);
        const belowSlidePx = aboveSlidePx - insertedSpanPx;
        if (lastInserted && belowSlidePx < -0.5) {
          // The part of the insertion that the scroll did not take, as in a transcript that does not
          // fill its view, moves the rows below it down. They glide to their new place.
          const mounted = readMountedRows(elements.turns);
          slideController.slideRows(mounted.slice(mounted.indexOf(lastInserted) + 1), belowSlidePx);
        }
        if (firstInserted && aboveSlidePx > 0.5) {
          slideController.slideRows(
            collectVisibleRowsAbove(
              elements.turns,
              elements.container,
              firstInserted,
              aboveSlidePx,
            ),
            aboveSlidePx,
          );
        }
        if (tailSlidePx > 0.5) {
          slideController.slide(elements, tailSlidePx, firstMountedKey);
        } else {
          slideController.syncBaseline(elements.container, firstMountedKey);
        }
        return;
      }

      const measuredGrowthPx = slideController.readGrowthPx(elements.container, firstMountedKey);
      const addedHeightPx =
        measuredGrowthPx !== null ? measuredGrowthPx : measureVerticalSpan(newlyMounted);
      const didSlide = isFollowingTail
        ? slideController.slide(elements, addedHeightPx, firstMountedKey)
        : false;
      const rowKeyframes = didSlide ? ENTRY_FADE_KEYFRAMES : ENTRY_KEYFRAMES;
      let lastRowAnimation: Animation | null = null;
      for (const row of newlyMounted) {
        lastRowAnimation = row.animate(rowKeyframes, ENTRY_TIMING);
      }
      if (!didSlide && isFollowingTail && lastRowAnimation && !slideController.isSliding()) {
        slideController.trackPendingEntry(lastRowAnimation, elements.container, firstMountedKey);
      } else if (!didSlide) {
        slideController.syncBaseline(elements.container, firstMountedKey);
      }
      return;
    }

    if (!isFollowingTail) {
      slideController.syncBaseline(elements.container, firstMountedKey);
      return;
    }

    const didTailOpenRunGrow = Boolean(
      tailOpenRun &&
      previousTailRun &&
      previousTailRun.sessionKey === sessionKey &&
      previousTailRun.runKey === tailOpenRun.runKey &&
      tailOpenRun.callCount > previousTailRun.callCount,
    );
    const didTailRowUpdate = previousTailRow !== null && previousTailRow.row !== currentLastRow;

    syncScrollPosition();
    if (didTailOpenRunGrow || didTailRowUpdate || slideController.isActive()) {
      const growthPx = slideController.readGrowthPx(elements.container, firstMountedKey);
      if (growthPx !== null && growthPx > 0.5) {
        slideController.slide(elements, growthPx, firstMountedKey);
        return;
      }
    }

    slideController.syncBaseline(elements.container, firstMountedKey);
  }, [
    containerRef,
    entering,
    isGrouped,
    isLatestWindow,
    isPinned,
    mountedRows,
    rows,
    sessionKey,
    slideController,
    syncScrollPosition,
    tailOpenRun,
    turnsClipRef,
    turnsRef,
  ]);
}
