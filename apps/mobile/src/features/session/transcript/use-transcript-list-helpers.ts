import type { SessionHistoryPaginationState } from "@openducktor/frontend-core/types/agent-orchestrator";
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
import type { TranscriptPaginationControl } from "./transcript-notice-context";
import type { TranscriptListItem } from "./transcript-list-items";
import {
  type ListPlace,
  readListPlace,
  SLOT_KIND,
  type TranscriptListSlot,
} from "./transcript-list-slots";

/** A list that waits mounts after the scroll rests this long, so its mount never drops a frame. */
const PREPARE_REST_MS = 200;
/** The next earlier page loads this far before the top: in points, and in screens. */
const EARLIER_LOAD_MIN_DISTANCE = 1200;
const EARLIER_LOAD_VIEWPORTS = 2;

/** Tracks which jump-list slots are mounted and mounts standby slots while the scroll rests. */
export const useTranscriptSlotPrep = () => {
  const [ready, setReady] = useState<ReadonlySet<TranscriptListSlot>>(() => new Set(["latestA"]));
  const prepare = useCallback((slot: TranscriptListSlot) => {
    setReady((current) => (current.has(slot) ? current : new Set([...current, slot])));
  }, []);
  const rest = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /**
   * Each scroll event calls this again, so a slot mounts only once the scroll rests. Only the slots
   * of the last event mount: a scroll that rests near the start of its list needs no other list.
   */
  const prepareAtRest = useCallback(
    (slots: readonly TranscriptListSlot[]) => {
      clearTimeout(rest.current);
      if (slots.length === 0) return;
      rest.current = setTimeout(() => slots.forEach(prepare), PREPARE_REST_MS);
    },
    [prepare],
  );
  useEffect(() => () => clearTimeout(rest.current), []);
  return { ready, prepare, prepareAtRest };
};

/**
 * Exposes the pagination context and loads the next earlier page before the reader reaches the top
 * of the `latest` list. It waits until the rows of the last page show, because the distance to the
 * top does not hold them before. It also waits for the end of the opening slide.
 */
export const useTranscriptAutoPagination = ({
  historyPagination,
  onLoadEarlier,
  rowsLength,
  isModelPending,
  settled,
  shownSlotRef,
  listRefs,
}: {
  historyPagination: SessionHistoryPaginationState | null;
  onLoadEarlier: (() => void) | null;
  rowsLength: number;
  isModelPending: boolean;
  /** True once the opening slide of the screen has ended. */
  settled: boolean;
  shownSlotRef: RefObject<TranscriptListSlot>;
  listRefs: Readonly<
    Record<TranscriptListSlot, RefObject<FlashListRef<TranscriptListItem> | null>>
  >;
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
  const rowsShow = settled && rowsLength > 0 && !isModelPending;
  const rowsShowRef = useRef(rowsShow);
  useLayoutEffect(() => {
    paginationControlRef.current = paginationControl;
    rowsShowRef.current = rowsShow;
  }, [paginationControl, rowsShow]);

  const maybeLoadEarlier = useCallback((slot: TranscriptListSlot, place: ListPlace) => {
    const paging = paginationControlRef.current;
    if (
      SLOT_KIND[slot] !== "latest" ||
      !rowsShowRef.current ||
      place.viewportHeight === 0 ||
      paging === null ||
      !paging.pagination.hasEarlier ||
      paging.pagination.loadingEarlier ||
      paging.pagination.earlierError !== null ||
      paging.onLoadEarlier === null
    ) {
      return;
    }
    const distance = Math.max(
      EARLIER_LOAD_MIN_DISTANCE,
      place.viewportHeight * EARLIER_LOAD_VIEWPORTS,
    );
    if (place.fromTop < distance) paging.onLoadEarlier();
  }, []);

  // A page can leave the height of the list unchanged, such as tool calls that join one run. The
  // list then reports no new place, so read it after each page.
  const pageCursor = historyPagination?.nextBeforeMessageId;
  useEffect(() => {
    void pageCursor;
    if (!rowsShow) return;
    const slot = shownSlotRef.current;
    const place = readListPlace(SLOT_KIND[slot], listRefs[slot].current);
    if (place) maybeLoadEarlier(slot, place);
  }, [listRefs, maybeLoadEarlier, pageCursor, rowsShow, shownSlotRef]);

  return { paginationControl, maybeLoadEarlier };
};
