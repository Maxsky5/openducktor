import type { AgentChatTranscriptNotice } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import type { SessionHistoryPaginationState } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { FlashListRef } from "@shopify/flash-list";
import {
  type ComponentRef,
  type ReactElement,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigation } from "expo-router/react-navigation";
import { Platform, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SentFeedbackScope } from "@/features/feedback/sent-feedback";
import { useSessionTarget } from "@/features/session/session-target";
import { pushSingletonScreen } from "@/navigation/push-screen";
import { routes } from "@/navigation/routes";
import { useScreenSettled } from "@/navigation/screen-settled";
import { useListViewport, ViewportProvider } from "@/rich-content/viewport/use-in-viewport";
import { NativeParagraphKeyContext } from "@/ui/use-native-paragraph-key";
import { PaneWidthProvider, useFontScale, usePaneWidth } from "@/ui/window-metrics";
import type { JumpToLatestSignal } from "./jump-to-latest-signal";
import { TranscriptChatList } from "./transcript-chat-list";
import { TranscriptLatestButton, TranscriptTopButton } from "./transcript-controls";
import {
  initialTranscriptFollowState,
  isPureTranscriptPrepend,
  reduceTranscriptFollow,
  type TranscriptFollowEvent,
  type TranscriptFollowState,
  transcriptContentKey,
} from "./transcript-follow";
import { usePublishToolCallSource } from "./tool-call-sources";
import { TranscriptFullViewSheet } from "./transcript-full-view";
import type {
  TranscriptListItem,
  TranscriptListItems,
  TranscriptListKind,
} from "./transcript-list-items";
import {
  TranscriptNoticeContext,
  TranscriptPaginationContext,
  TranscriptStartupContext,
} from "./transcript-notice-context";
import { useTranscriptAutoPagination, useTranscriptSlotPrep } from "./use-transcript-list-helpers";
import { mergePrependedHeldRows } from "./transcript-shown-rows";
import type { PresentToolCall } from "./transcript-row-type";
import type { TranscriptFullView } from "./transcript-rows-context";
import {
  isNearListStart,
  jumpSlot,
  LIST_START,
  type ListPlace,
  PARTNER_SLOT,
  SLOT_KIND,
  TRANSCRIPT_LIST_SLOTS,
  type TranscriptListSlot,
} from "./transcript-list-slots";
import {
  type ShownTranscriptList,
  TRANSCRIPT_ACTIONS,
  useTranscriptListJumps,
} from "./use-transcript-list-jumps";
import { useRowState, useTranscriptRowsContext } from "./use-transcript-rows";
import { TranscriptRowsProvider } from "./transcript-rows-context";
import { createVisibleRowsStore } from "./transcript-visibility";

export type TranscriptListProps = {
  rows: readonly AgentChatTranscriptRow[];
  managed: readonly SubagentMeta[];
  activeStreamingMessageId: string | null;
  messagesVersion: number;
  notice: AgentChatTranscriptNotice | null;
  startupAttemptId?: string | null | undefined;
  presentToolCall: PresentToolCall;
  subagentPendingCountBySessionKey: Readonly<Record<string, number>>;
  onOpenSubagent: (target: AgentSessionTranscriptTarget) => void;
  /** True while the rows of the latest messages build. */
  isModelPending: boolean;
  historyPagination?: SessionHistoryPaginationState | null | undefined;
  onLoadEarlier?: (() => void) | null | undefined;
  latestSignal: JumpToLatestSignal;
};

/**
 * The rows that a list shows. A list shows each change at once only while it is on screen and the
 * reader follows the latest message, or reads the list of the first rows, which adds new rows at
 * its far end. Otherwise its rows do not change: the reader who scrolled up in the `latest` list
 * reads still rows until "New activity", while earlier pages still prepend cleanly at the top of
 * the shown list without churning hidden standby lists.
 */
const useShownRows = (
  rows: readonly AgentChatTranscriptRow[],
  live: boolean,
  acceptPrepends: boolean,
): readonly AgentChatTranscriptRow[] => {
  const [heldRows, setHeldRows] = useState<readonly AgentChatTranscriptRow[] | null>(null);
  if (!live && heldRows === null) setHeldRows(rows);
  if (live && heldRows !== null) setHeldRows(null);
  const nextHeld =
    !live && acceptPrepends && heldRows !== null
      ? mergePrependedHeldRows(heldRows, rows)
      : heldRows;
  if (nextHeld !== heldRows) setHeldRows(nextHeld);
  return live ? rows : (nextHeld ?? rows);
};

/**
 * Tracks changes to the live tail separately from earlier-page prepends so loading earlier
 * history while scrolled up does not trigger a false "New activity" pill.
 */
const useTailActivityKey = (
  rows: readonly AgentChatTranscriptRow[],
  messagesVersion: number,
): string => {
  const [tracked, setTracked] = useState(() => ({
    rows,
    messagesVersion,
    tailRowCount: rows.length,
    tailVersion: 0,
  }));
  if (tracked.rows !== rows || tracked.messagesVersion !== messagesVersion) {
    const purePrepend = isPureTranscriptPrepend(tracked.rows, rows);
    const nextTracked = purePrepend
      ? {
          rows,
          messagesVersion,
          tailRowCount: tracked.tailRowCount,
          tailVersion: tracked.tailVersion,
        }
      : {
          rows,
          messagesVersion,
          tailRowCount: rows.length,
          tailVersion: tracked.tailVersion + 1,
        };
    setTracked(nextTracked);
    return transcriptContentKey({
      rowCount: nextTracked.tailRowCount,
      lastRowKey: rows[rows.length - 1]?.key ?? null,
      messagesVersion: nextTracked.tailVersion,
    });
  }
  return transcriptContentKey({
    rowCount: tracked.tailRowCount,
    lastRowKey: rows[rows.length - 1]?.key ?? null,
    messagesVersion: tracked.tailVersion,
  });
};

/**
 * The width of the transcript pane, which keys the text measurements of its rows. A side panel or a
 * rail makes the pane narrower than the window. The first rows mount after the layout effect, so
 * they get the right width.
 */
const usePaneMeasure = (
  frameRef: RefObject<ComponentRef<typeof View> | null>,
  onFrameLayout: () => void,
) => {
  const [paneWidth, setPaneWidth] = useState(usePaneWidth());
  const measurePane = useCallback(() => {
    const pane = frameRef.current;
    if (pane) setPaneWidth(Math.round(pane.getBoundingClientRect().width));
  }, [frameRef]);
  useLayoutEffect(measurePane, [measurePane]);
  const onPaneLayout = useCallback(() => {
    measurePane();
    onFrameLayout();
  }, [measurePane, onFrameLayout]);
  return { paneWidth, onPaneLayout };
};

/**
 * The transcript of the open session as FlashList chats. A list measures only the rows that it
 * mounts, so only its start has an exact place. A jump to an end shows a list that waits, hidden,
 * at that end, so the jump shows its rows in the next frame. The list that leaves goes back to its
 * start. The transcript opens on a `latest` list at the latest message, and mounts the other
 * lists while the scroll rests.
 */
export function TranscriptList({
  rows,
  managed,
  activeStreamingMessageId,
  messagesVersion,
  notice,
  startupAttemptId = null,
  presentToolCall,
  subagentPendingCountBySessionKey,
  onOpenSubagent,
  isModelPending,
  historyPagination = null,
  onLoadEarlier = null,
  latestSignal,
}: TranscriptListProps): ReactElement {
  const fontScale = useFontScale();
  const paragraphKey = Platform.OS === "ios" ? fontScale : undefined;
  const latestA = useRef<FlashListRef<TranscriptListItem>>(null);
  const latestB = useRef<FlashListRef<TranscriptListItem>>(null);
  const firstA = useRef<FlashListRef<TranscriptListItem>>(null);
  const firstB = useRef<FlashListRef<TranscriptListItem>>(null);
  const refs = useMemo(() => ({ latestA, latestB, firstA, firstB }), []);
  const latestAItems = useRef<TranscriptListItems>(null);
  const latestBItems = useRef<TranscriptListItems>(null);
  const firstAItems = useRef<TranscriptListItems>(null);
  const firstBItems = useRef<TranscriptListItems>(null);
  const itemRefs = useMemo(
    () => ({
      latestA: latestAItems,
      latestB: latestBItems,
      firstA: firstAItems,
      firstB: firstBItems,
    }),
    [],
  );
  const [shownSlot, setShownSlot] = useState<TranscriptListSlot>("latestA");
  /** The list on screen. A jump sets it before the list shows, so the leaving list stops reporting. */
  const shownSlotRef = useRef(shownSlot);
  const { ready, prepare, prepareAtRest } = useTranscriptSlotPrep();
  const places = useRef<Record<TranscriptListSlot, ListPlace>>({
    latestA: LIST_START,
    latestB: LIST_START,
    firstA: LIST_START,
    firstB: LIST_START,
  });

  const contentKey = useTailActivityKey(rows, messagesVersion);
  // React runs a reducer component again for each dispatch, even when its state stays the same.
  // Scroll events and streamed changes come many times a second, so the state renders again only
  // when the follow reducer returns a new state.
  const [initialFollow] = useState(() => initialTranscriptFollowState(contentKey));
  const followRef = useRef<TranscriptFollowState>(initialFollow);
  const [follow, setFollow] = useState(initialFollow);
  const dispatch = useCallback((event: TranscriptFollowEvent) => {
    const current = followRef.current;
    const next = reduceTranscriptFollow(current, event);
    if (next === current) return;
    followRef.current = next;
    setFollow(next);
  }, []);
  useEffect(() => {
    dispatch({ type: "content_changed", contentKey });
  }, [contentKey, dispatch]);
  // A list that is not mounted yet takes the rows of the moment it mounts.
  const live = (slot: TranscriptListSlot): boolean =>
    !ready.has(slot) || (slot === shownSlot && (SLOT_KIND[slot] === "first" || follow.atBottom));
  const slotRows = {
    latestA: useShownRows(rows, live("latestA"), shownSlot === "latestA"),
    latestB: useShownRows(rows, live("latestB"), shownSlot === "latestB"),
    firstA: useShownRows(rows, live("firstA"), shownSlot === "firstA"),
    firstB: useShownRows(rows, live("firstB"), shownSlot === "firstB"),
  };
  // The jumps read the rows of the list on screen, so they do not change with each streamed change.
  const shownRows = useRef(slotRows[shownSlot]);
  useLayoutEffect(() => {
    shownRows.current = slotRows[shownSlot];
  });

  const rowState = useRowState(
    activeStreamingMessageId,
    subagentPendingCountBySessionKey,
    live(shownSlot) ? null : managed,
  );
  const [fullView, setFullView] = useState<TranscriptFullView | null>(null);
  const closeFullView = useCallback(() => setFullView(null), []);
  const navigation = useNavigation();
  // The push of a preloaded screen gives it a new `navigation`. The ref keeps `openFullView`, which
  // every row reads, the same.
  const navigationRef = useRef(navigation);
  useLayoutEffect(() => {
    navigationRef.current = navigation;
  }, [navigation]);
  const { identity, sessionKey } = useSessionTarget();
  // The details of a call open on a pushed screen, so a swipe returns to the transcript. Pushing
  // directly on the stack skips the Expo Router queue and still prevents duplicate pushes.
  const openFullView = useCallback(
    (view: TranscriptFullView) => {
      if (view.kind === "tool") {
        pushSingletonScreen(
          navigationRef.current,
          "tool-call",
          routes.toolCall(identity, view.messageId, view.title).params,
        );
        return;
      }
      if (view.kind === "html_preview") {
        pushSingletonScreen(
          navigationRef.current,
          "html-preview",
          routes.htmlPreview(identity, {
            partId: view.partId,
            callId: view.callId,
            title: view.title,
            mode: view.mode,
          }).params,
        );
        return;
      }
      setFullView(view);
    },
    [identity],
  );
  // The sheet sits beside the lists, so it gets its own context with the same session facts.
  const [sheetVisibleRows] = useState(createVisibleRowsStore);
  const sheetContext = useTranscriptRowsContext({
    visibleRows: sheetVisibleRows,
    rowState,
    presentToolCall,
    onOpenSubagent,
    openFullView,
  });
  // The tool call screen above this screen reads the live calls and the session facts from here.
  const toolCallSource = useMemo(() => ({ context: sheetContext, rows }), [rows, sheetContext]);
  usePublishToolCallSource(sessionKey, toolCallSource);
  // Images and isolated pages in visible rows check their own position against this viewport.
  const {
    store: viewportStore,
    frameRef,
    onFrameLayout,
    onScroll: checkViewport,
  } = useListViewport();
  const { paneWidth, onPaneLayout } = usePaneMeasure(frameRef, onFrameLayout);
  // Each image and isolated page near the screen measures its position on a viewport check. They
  // load one screen ahead, so a check after each quarter screen of scroll, and at rest, is enough.
  const checkedAt = useRef<number | null>(null);
  const notifyViewport = useCallback(
    (place: ListPlace | null) => {
      const offset = place?.fromTop ?? null;
      if (
        place !== null &&
        offset !== null &&
        checkedAt.current !== null &&
        Math.abs(offset - checkedAt.current) < place.viewportHeight / 4
      ) {
        return;
      }
      checkedAt.current = offset;
      checkViewport();
    },
    [checkViewport],
  );

  const show = useCallback(
    (kind: TranscriptListKind) => {
      const target = jumpSlot(shownSlotRef.current, kind);
      shownSlotRef.current = target;
      prepare(target);
      setShownSlot(target);
    },
    [prepare],
  );

  const { paginationControl, maybeLoadEarlier } = useTranscriptAutoPagination({
    historyPagination,
    onLoadEarlier,
    rowsLength: rows.length,
    isModelPending,
    settled: useScreenSettled(),
    shownSlotRef,
    listRefs: refs,
  });

  const onPlace = useCallback(
    (slot: TranscriptListSlot, place: ListPlace, scrolled: boolean) => {
      places.current[slot] = place;
      if (slot !== shownSlotRef.current) return;
      if (scrolled) {
        notifyViewport(place);
        dispatch({
          type: "scrolled",
          distanceFromBottom: place.fromBottom,
          distanceFromTop: place.fromTop,
          viewportHeight: place.viewportHeight,
        });
      } else {
        dispatch({
          type: "content_measured",
          distanceFromTop: place.fromTop,
          viewportHeight: place.viewportHeight,
        });
      }
      maybeLoadEarlier(slot, place);
      if (!scrolled) return;
      // Far from the start of the list on screen, a jump shows another list, so mount it.
      if (isNearListStart(SLOT_KIND[slot], place)) prepareAtRest([]);
      else if (SLOT_KIND[slot] === "latest") prepareAtRest([PARTNER_SLOT[slot], "firstA"]);
      else prepareAtRest([PARTNER_SLOT[slot]]);
    },
    [dispatch, maybeLoadEarlier, notifyViewport, prepareAtRest],
  );
  const placeHandlers = useMemo(() => {
    const report = (slot: TranscriptListSlot) => (place: ListPlace, scrolled: boolean) =>
      onPlace(slot, place, scrolled);
    return {
      latestA: report("latestA"),
      latestB: report("latestB"),
      firstA: report("firstA"),
      firstB: report("firstB"),
    };
  }, [onPlace]);
  // The list of the first rows hands over to a `latest` list when the reader comes to rest at its
  // end, so the transcript follows the latest message again. Both show the same rows there.
  const onRest = useCallback(() => {
    notifyViewport(null);
    const slot = shownSlotRef.current;
    if (SLOT_KIND[slot] !== "first" || places.current[slot].fromBottom >= 1) return;
    dispatch({ type: "jumped_to_latest" });
    show("latest");
  }, [dispatch, notifyViewport, show]);
  /** The transcript index of the row at the top of the screen, for the user message moves. */
  const topRow = useRef(0);
  const onTopRow = useCallback((rowIndex: number) => {
    topRow.current = rowIndex;
  }, []);

  const shown = useMemo<ShownTranscriptList>(
    () => ({
      kind: SLOT_KIND[shownSlot],
      rows: () => shownRows.current,
      items: () => itemRefs[shownSlotRef.current].current,
      list: refs[shownSlot],
      place: () => places.current[shownSlotRef.current],
      isReady: (kind) => ready.has(jumpSlot(shownSlot, kind)),
      show,
    }),
    [itemRefs, ready, refs, show, shownSlot],
  );
  const jumps = useTranscriptListJumps({ shown, topRow, dispatch, latestSignal });

  return (
    <ViewportProvider value={viewportStore}>
      <View ref={frameRef} style={styles.fill} onLayout={onPaneLayout}>
        <SentFeedbackScope>
          <PaneWidthProvider value={paneWidth}>
            <NativeParagraphKeyContext value={paragraphKey}>
              <TranscriptStartupContext value={startupAttemptId}>
                <TranscriptPaginationContext value={paginationControl}>
                  <TranscriptNoticeContext value={notice}>
                    {TRANSCRIPT_LIST_SLOTS.map((slot) =>
                      ready.has(slot) ? (
                        <TranscriptChatList
                          key={slot}
                          kind={SLOT_KIND[slot]}
                          rows={slotRows[slot]}
                          shown={slot === shownSlot}
                          listRef={refs[slot]}
                          itemsRef={itemRefs[slot]}
                          rowState={rowState}
                          presentToolCall={presentToolCall}
                          onOpenSubagent={onOpenSubagent}
                          openFullView={openFullView}
                          onPlace={placeHandlers[slot]}
                          onRest={onRest}
                          onTopRow={onTopRow}
                          accessibilityActions={TRANSCRIPT_ACTIONS}
                          onAccessibilityAction={jumps.onAccessibilityAction}
                        />
                      ) : null,
                    )}
                  </TranscriptNoticeContext>
                </TranscriptPaginationContext>
              </TranscriptStartupContext>
            </NativeParagraphKeyContext>
          </PaneWidthProvider>
          <TranscriptTopButton atTop={follow.atTop} onJumpToTop={jumps.jumpToTop} />
          <TranscriptLatestButton
            atBottom={follow.atBottom}
            hasNewActivity={follow.hasNewActivity}
            onJumpToLatest={jumps.jumpToLatest}
          />
          {fullView ? (
            <TranscriptRowsProvider value={sheetContext}>
              <TranscriptFullViewSheet view={fullView} onClose={closeFullView} />
            </TranscriptRowsProvider>
          ) : null}
        </SentFeedbackScope>
      </View>
    </ViewportProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
