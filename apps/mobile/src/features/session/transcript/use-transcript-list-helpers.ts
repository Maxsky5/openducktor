import type { SessionHistoryPaginationState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TranscriptPaginationControl } from "./transcript-notice-context";
import { type ListPlace, SLOT_KIND, type TranscriptListSlot } from "./transcript-list-slots";

/** A list that waits mounts in idle time, so it does not slow the transcript down. */
const PREPARE_TIMEOUT_MS = 2000;
/** Minimum distance in points from the top edge before auto-fetching the next earlier page. */
const EARLIER_LOAD_THRESHOLD_MIN = 600;

/** Tracks which jump-list slots are mounted and warms standby slots in idle time. */
export const useTranscriptSlotPrep = () => {
  const [ready, setReady] = useState<ReadonlySet<TranscriptListSlot>>(() => new Set(["latestA"]));
  const prepare = useCallback((slot: TranscriptListSlot) => {
    setReady((current) => (current.has(slot) ? current : new Set([...current, slot])));
  }, []);
  const idleCallbacks = useRef(new Map<TranscriptListSlot, number>());
  const prepareInIdleTime = useCallback(
    (slot: TranscriptListSlot) => {
      if (idleCallbacks.current.has(slot)) return;
      const handle = requestIdleCallback(() => prepare(slot), { timeout: PREPARE_TIMEOUT_MS });
      idleCallbacks.current.set(slot, handle);
    },
    [prepare],
  );
  useEffect(() => {
    const pending = idleCallbacks.current;
    return () => {
      for (const handle of pending.values()) cancelIdleCallback(handle);
    };
  }, []);
  return { ready, prepare, prepareInIdleTime };
};

/**
 * Exposes pagination context and triggers automatic earlier-page loading when the reader scrolls
 * near the top of the `latest` list or when a loaded page with earlier history is too short to
 * fill the viewport.
 */
export const useTranscriptAutoPagination = ({
  historyPagination,
  onLoadEarlier,
  rowsLength,
}: {
  historyPagination: SessionHistoryPaginationState | null;
  onLoadEarlier: (() => void) | null;
  rowsLength: number;
}) => {
  const paginationControl = useMemo<TranscriptPaginationControl | null>(
    () =>
      historyPagination &&
      (historyPagination.hasEarlier ||
        historyPagination.loadingEarlier ||
        historyPagination.earlierError !== null)
        ? { pagination: historyPagination, onLoadEarlier }
        : null,
    [historyPagination, onLoadEarlier],
  );
  const paginationControlRef = useRef(paginationControl);
  const rowsLengthRef = useRef(rowsLength);
  useLayoutEffect(() => {
    paginationControlRef.current = paginationControl;
    rowsLengthRef.current = rowsLength;
  }, [paginationControl, rowsLength]);

  const maybeLoadEarlier = useCallback(
    (slot: TranscriptListSlot, place: ListPlace, scrolled: boolean) => {
      const paging = paginationControlRef.current;
      if (
        SLOT_KIND[slot] !== "latest" ||
        paging === null ||
        !paging.pagination.hasEarlier ||
        paging.pagination.loadingEarlier ||
        paging.pagination.earlierError !== null ||
        paging.onLoadEarlier === null
      ) {
        return;
      }
      if (scrolled) {
        if (place.fromTop < Math.max(EARLIER_LOAD_THRESHOLD_MIN, place.viewportHeight * 1.5)) {
          paging.onLoadEarlier();
        }
        return;
      }
      if (
        rowsLengthRef.current > 0 &&
        place.viewportHeight > 0 &&
        place.fromTop + place.fromBottom < place.viewportHeight * 0.5
      ) {
        paging.onLoadEarlier();
      }
    },
    [],
  );

  return { paginationControl, maybeLoadEarlier };
};
