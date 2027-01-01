import { type RefObject, use, useLayoutEffect, useMemo, useRef, useState } from "react";
import { arraysEqual } from "@/lib/arrays-equal";
import type { AgentChatThreadModel } from "./agent-chat.types";
import type { AgentChatTranscriptPresentation } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript.types";
import { useAgentChatSettings } from "./agent-chat-settings-context";
import { isAssistantMessageStreaming } from "@openducktor/frontend-core/sessions/transcript/agent-chat-streaming";
import type {
  AgentChatTranscriptRow,
  AgentChatTurnAnchor,
  AgentChatUserMessageAnchor,
} from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import type { SessionHistoryPaginationState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { useAgentChatTranscriptModel } from "@openducktor/frontend-core/sessions/transcript/use-agent-chat-transcript-model";
import type { AgentChatTranscriptNavigation } from "./use-agent-chat-transcript-navigation";
import { useAgentChatWindow } from "./use-agent-chat-window";
import type { TailOpenToolRun } from "./use-agent-chat-row-entry-motion";
import {
  groupToolRuns,
  NO_TOOL_RUNS,
  readEarlierCalls,
} from "@openducktor/frontend-core/sessions/transcript/tool-runs";
import {
  type AgentChatTurnItem,
  buildToolRunWindowRows,
  buildTurnItems,
  foldUserMessageAnchors,
  type ToolRunDisplay,
  type ToolRunFolds,
  type ToolRunWindowRows,
} from "./agent-chat-tool-run-layout";
import { buildAgentChatTurnAnchors } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import {
  type ToolRunActions,
  type ToolRunFoldStore,
  useToolRunClassifier,
  useToolRunDisplay,
  useToolRunFolds,
} from "./agent-chat-tool-run-folds";
import { REVEAL_ELEMENT_EVENT } from "@/lib/reveal-element";
import { readTranscriptWait } from "@openducktor/frontend-core/sessions/transcript/transcript-load-phase";
import { useTranscriptLoadPhase } from "@openducktor/frontend-core/sessions/transcript/use-transcript-load-phase";
import {
  type TranscriptSessions,
  useTranscriptSessionGate,
} from "@openducktor/frontend-core/sessions/transcript/transcript-session-references";
import { ActiveWorkspaceContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useAgentChatTranscriptReveal } from "./use-agent-chat-transcript-reveal";
import { useTranscriptLocalImagesPrefetch } from "./use-transcript-local-images-prefetch";

const EMPTY_TRANSCRIPT_ROWS: AgentChatTranscriptRow[] = [];
const EMPTY_TURN_ANCHORS: AgentChatTurnAnchor[] = [];
const EMPTY_USER_MESSAGE_ANCHORS: AgentChatUserMessageAnchor[] = [];

/** What the transcript shows: its content with its notice, or its skeleton while it waits. */
export type AgentChatTranscriptView =
  | { kind: "content"; notice: AgentChatTranscriptPresentation["notice"] }
  | { kind: "skeleton"; label: string };

export type AgentChatRenderedTurn = {
  key: string;
  rows: AgentChatTranscriptRow[];
  /** The rows of the turn, with the calls of each tool run together. */
  items: AgentChatTurnItem[];
  activeStreamingAssistantMessageId: string | null;
};

const areTurnAnchorsEqual = (
  left: readonly AgentChatTurnAnchor[],
  right: readonly AgentChatTurnAnchor[],
): boolean =>
  arraysEqual(
    left,
    right,
    (anchor, next) =>
      anchor.key === next.key &&
      anchor.startRow === next.startRow &&
      anchor.endRowExclusive === next.endRowExclusive,
  );

const areTurnRowsIdentical = (
  previousRows: readonly AgentChatTranscriptRow[],
  visibleRows: readonly AgentChatTranscriptRow[],
  startRow: number,
  endRowExclusive: number,
): boolean => {
  const length = endRowExclusive - startRow;
  if (previousRows.length !== length) return false;
  for (let index = 0; index < length; index += 1) {
    if (previousRows[index] !== visibleRows[startRow + index]) return false;
  }
  return true;
};

const areTurnItemsIdentical = (
  previousItems: readonly AgentChatTurnItem[],
  nextItems: readonly AgentChatTurnItem[],
): boolean =>
  arraysEqual(previousItems, nextItems, (item, nextItem) => {
    if (item.kind !== nextItem.kind) return false;
    return item.kind === "row"
      ? nextItem.kind === "row" && item.row === nextItem.row
      : item === nextItem;
  });

const readTailOpenToolRun = (
  windowRows: ToolRunWindowRows,
  folds: ToolRunFolds,
  visibleCalls: number,
): TailOpenToolRun | null => {
  const lastRow = windowRows.rows.at(-1);
  if (!lastRow) return null;
  const run = windowRows.runs.get(lastRow.key);
  if (!run || folds.choices.get(run.runKey) === "folded") return null;
  const earlier = readEarlierCalls(run.rows.length, folds.keptHidden.get(run.runKey), visibleCalls);
  if (earlier.earlierCallCount > 0) return null;
  return { runKey: run.runKey, callCount: run.rows.length };
};

const getTurnActiveStreamingAssistantMessageId = (
  rows: AgentChatTranscriptRow[],
  activeStreamingAssistantMessageId: string | null,
): string | null => {
  if (!activeStreamingAssistantMessageId) {
    return null;
  }

  // Duplicate message ids can exist in recovered transcripts; only the still-streaming assistant row
  // should make its containing turn active.
  return rows.some(
    (row) =>
      row.kind === "message" &&
      row.message.id === activeStreamingAssistantMessageId &&
      isAssistantMessageStreaming(row.message),
  )
    ? activeStreamingAssistantMessageId
    : null;
};

const buildRenderedTurn = ({
  turn,
  previous,
  visibleRows,
  windowRows,
  folds,
  toolRunDisplay,
  sessionStreamingAssistantMessageId,
}: {
  turn: AgentChatTurnAnchor;
  previous: AgentChatRenderedTurn | undefined;
  visibleRows: readonly AgentChatTranscriptRow[];
  windowRows: ReturnType<typeof buildToolRunWindowRows>;
  folds: ReturnType<typeof useToolRunFolds>;
  toolRunDisplay: ToolRunDisplay;
  sessionStreamingAssistantMessageId: string | null;
}): AgentChatRenderedTurn => {
  if (
    previous &&
    areTurnRowsIdentical(previous.rows, visibleRows, turn.startRow, turn.endRowExclusive)
  ) {
    const activeStreamingAssistantMessageId = getTurnActiveStreamingAssistantMessageId(
      previous.rows,
      sessionStreamingAssistantMessageId,
    );
    const hasToolRunInTurn =
      previous.items.some((item) => item.kind === "tool_run") ||
      previous.rows.some((row) => windowRows.runs.has(row.key));
    const items = hasToolRunInTurn
      ? buildTurnItems(previous.rows, windowRows, folds, toolRunDisplay)
      : previous.items;
    if (
      previous.activeStreamingAssistantMessageId === activeStreamingAssistantMessageId &&
      (items === previous.items || areTurnItemsIdentical(previous.items, items))
    ) {
      return previous;
    }
    return {
      key: turn.key,
      rows: previous.rows,
      items,
      activeStreamingAssistantMessageId,
    };
  }

  const rows = visibleRows.slice(turn.startRow, turn.endRowExclusive);
  return {
    key: turn.key,
    rows,
    items: buildTurnItems(rows, windowRows, folds, toolRunDisplay),
    activeStreamingAssistantMessageId: getTurnActiveStreamingAssistantMessageId(
      rows,
      sessionStreamingAssistantMessageId,
    ),
  };
};

type UseAgentChatRenderedTranscriptArgs = {
  transcript: AgentChatThreadModel["transcript"];
  runtimePresentation: AgentChatThreadModel["runtimePresentation"];
  messagesContainerRef: AgentChatThreadModel["messagesContainerRef"];
  scrollToBottomOnSendRef: AgentChatThreadModel["scrollToBottomOnSendRef"];
  toolRunFolds: ToolRunFoldStore;
  hasPendingFirstMessage?: boolean;
};

type UseAgentChatRenderedTranscriptResult = {
  messagesContentRef: RefObject<HTMLDivElement | null>;
  turnsClipRef: RefObject<HTMLDivElement | null>;
  turnsRef: RefObject<HTMLDivElement | null>;
  renderedTurns: AgentChatRenderedTurn[];
  windowStart: number;
  /** The earlier pages of the shown rows, or null for a transcript without pages. */
  historyPagination: SessionHistoryPaginationState | null;
  /** The sessions that the transcript names, which its session chips read. */
  transcriptSessions: TranscriptSessions;
  view: AgentChatTranscriptView;
  isNearBottom: boolean;
  isNearTop: boolean;
  scrollToBottom: () => void;
  scrollToTop: () => void;
  prepareLoadEarlier: () => void;
  toolRunActions: ToolRunActions;
  userMessageAnchors: AgentChatUserMessageAnchor[];
  navigation: AgentChatTranscriptNavigation;
};

/**
 * The pagination that belongs to the shown rows. A long transcript can show its new rows some
 * frames after its session changed. The control above the rows changes with them, so it does not
 * leave alone and move them.
 */
const useShownHistoryPagination = (
  sessionKey: string | null,
  current: SessionHistoryPaginationState | null,
  showsCurrentRows: boolean,
): SessionHistoryPaginationState | null => {
  const [shown, setShown] = useState({ sessionKey, pagination: current });
  if (shown.sessionKey === sessionKey && (shown.pagination === current || !showsCurrentRows)) {
    return shown.pagination;
  }
  setShown({ sessionKey, pagination: current });
  return current;
};

export function useAgentChatRenderedTranscript({
  transcript,
  runtimePresentation,
  messagesContainerRef,
  scrollToBottomOnSendRef,
  toolRunFolds,
  hasPendingFirstMessage = false,
}: UseAgentChatRenderedTranscriptArgs): UseAgentChatRenderedTranscriptResult {
  const { session, displayedSessionKey, shouldResetWindow, notice } = transcript;
  const showThinkingMessages = useAgentChatSettings()?.showThinkingMessages ?? false;
  const messagesContentRef = useRef<HTMLDivElement | null>(null);
  const turnsClipRef = useRef<HTMLDivElement | null>(null);
  const turnsRef = useRef<HTMLDivElement | null>(null);
  const {
    transcriptState: modelState,
    hasRowsForActiveSession,
    hasCurrentRowsForActiveSession,
    isTranscriptModelMissing,
  } = useAgentChatTranscriptModel({
    session,
    showThinkingMessages,
  });
  // A transcript outside the app shell, such as a preview, has no open workspace.
  const workspaceId = use(ActiveWorkspaceContext)?.activeWorkspace?.workspaceId ?? null;
  // Each session chip shows its final title and icon in its first frame.
  const {
    model: transcriptModelState,
    waiting: sessionsLoading,
    sessions: transcriptSessions,
  } = useTranscriptSessionGate({
    model: modelState,
    workspaceId,
    loadKey: displayedSessionKey,
  });
  const historyPagination = useShownHistoryPagination(
    displayedSessionKey,
    session?.historyPagination ?? null,
    hasCurrentRowsForActiveSession && transcriptModelState.rows === modelState.rows,
  );
  // Each tool run is one row of the row window, so the rows after a long run stay in reach.
  const classify = useToolRunClassifier(runtimePresentation);
  const windowRows = useMemo(
    () =>
      buildToolRunWindowRows(
        transcriptModelState.rows,
        groupToolRuns(transcriptModelState.rows, classify),
      ),
    [transcriptModelState.rows, classify],
  );
  const localImages = useTranscriptLocalImagesPrefetch({
    windowRows,
    runnerId: session?.runnerId ?? transcript.target?.runnerId ?? null,
    workingDirectory: session?.workingDirectory ?? null,
    loadKey: displayedSessionKey,
  });
  const { view: loadView, revealedAt } = useTranscriptLoadPhase({
    loadKey: displayedSessionKey,
    wait: readTranscriptWait({
      notice,
      hasRows: hasRowsForActiveSession,
      rowsBuilding: isTranscriptModelMissing,
      // Each load state of the desktop transcript comes with its load notice.
      transcriptLoading: false,
      sessionsLoading: sessionsLoading || localImages.waiting,
    }),
  });
  // The notice shows with the content. A load shows its wait instead.
  const view = useMemo<AgentChatTranscriptView>(
    () => (loadView.kind === "content" ? { kind: "content", notice } : loadView),
    [loadView, notice],
  );
  const effectiveShouldResetTranscriptWindow = shouldResetWindow || isTranscriptModelMissing;
  const folds = useToolRunFolds(toolRunFolds);
  const toolRunDisplay = useToolRunDisplay();
  const previousTurnAnchorsRef = useRef<AgentChatTurnAnchor[]>([]);
  const turnAnchors = useMemo(() => {
    const next =
      windowRows.layoutKey === ""
        ? transcriptModelState.turnAnchors
        : buildAgentChatTurnAnchors(windowRows.rows);
    return areTurnAnchorsEqual(previousTurnAnchorsRef.current, next)
      ? previousTurnAnchorsRef.current
      : next;
  }, [windowRows, transcriptModelState.turnAnchors]);
  const rawUserMessageAnchors = useMemo(
    () => foldUserMessageAnchors(transcriptModelState.userMessageAnchors, windowRows.layoutKey),
    [transcriptModelState.userMessageAnchors, windowRows.layoutKey],
  );
  const userMessageAnchors = localImages.waiting
    ? EMPTY_USER_MESSAGE_ANCHORS
    : rawUserMessageAnchors;
  const tailOpenRun = useMemo(
    () => readTailOpenToolRun(windowRows, folds, toolRunDisplay.toolGroupVisibleCalls),
    [folds, toolRunDisplay.toolGroupVisibleCalls, windowRows],
  );
  const gatedWindowRows = localImages.waiting ? EMPTY_TRANSCRIPT_ROWS : windowRows.rows;
  const gatedTurnAnchors = localImages.waiting ? EMPTY_TURN_ANCHORS : turnAnchors;
  const {
    visibleRows,
    visibleTurnAnchors,
    windowStart,
    isNearBottom,
    isNearTop,
    scrollToBottom,
    scrollToTop,
    prepareLoadEarlier,
    navigation,
  } = useAgentChatWindow({
    rows: gatedWindowRows,
    turnAnchors: gatedTurnAnchors,
    displayedSessionKey,
    shouldResetForTranscriptLoad: effectiveShouldResetTranscriptWindow,
    messagesContainerRef,
    messagesContentRef,
    turnsClipRef,
    turnsRef,
    isGrouped: classify !== NO_TOOL_RUNS,
    tailOpenRun,
    hasPendingFirstMessage,
  });
  const previousTurnsRef = useRef<AgentChatRenderedTurn[]>([]);
  const previousTurnsByKeyRef = useRef<Map<string, AgentChatRenderedTurn>>(new Map());
  const renderedTurns = useMemo<AgentChatRenderedTurn[]>(() => {
    if (visibleRows.length === 0) {
      return previousTurnsRef.current.length === 0 ? previousTurnsRef.current : [];
    }

    const previousByKey = previousTurnsByKeyRef.current;
    const turns = visibleTurnAnchors.map((turn) =>
      buildRenderedTurn({
        turn,
        previous: previousByKey.get(turn.key),
        visibleRows,
        windowRows,
        folds,
        toolRunDisplay,
        sessionStreamingAssistantMessageId: transcriptModelState.activeStreamingAssistantMessageId,
      }),
    );
    const previousTurns = previousTurnsRef.current;
    return arraysEqual(previousTurns, turns, (previousTurn, nextTurn) => previousTurn === nextTurn)
      ? previousTurns
      : turns;
  }, [
    folds,
    toolRunDisplay,
    visibleRows,
    visibleTurnAnchors,
    windowRows,
    transcriptModelState.activeStreamingAssistantMessageId,
  ]);

  useLayoutEffect(() => {
    previousTurnAnchorsRef.current = turnAnchors;
    previousTurnsRef.current = renderedTurns;
    previousTurnsByKeyRef.current = new Map(renderedTurns.map((turn) => [turn.key, turn]));
  }, [renderedTurns, turnAnchors]);

  // A transcript that follows its end stops following, so the run stays where the reader pressed
  // it. Scroll anchoring then keeps the content in view while the run changes its height.
  const toolRunActions = useMemo<ToolRunActions>(() => {
    const stopFollowing = (header: HTMLElement): void => {
      header.dispatchEvent(new Event(REVEAL_ELEMENT_EVENT, { bubbles: true }));
    };
    return {
      toggle: (runKey, header, folded) => {
        stopFollowing(header);
        toolRunFolds.choose(runKey, folded ? "open" : "folded");
      },
      showEarlier: (runKey, header, keptHidden) => {
        stopFollowing(header);
        toolRunFolds.showEarlier(runKey, keptHidden);
      },
      hideEarlier: (runKey, header) => {
        stopFollowing(header);
        toolRunFolds.hideEarlier(runKey);
      },
    };
  }, [toolRunFolds]);

  useLayoutEffect(() => {
    scrollToBottomOnSendRef.current = scrollToBottom;
  }, [scrollToBottom, scrollToBottomOnSendRef]);

  // Runs after the window effects, so the reveal reads the rows where the load placed them.
  useAgentChatTranscriptReveal({ revealedAt, hasPendingFirstMessage, messagesContainerRef });

  return {
    messagesContentRef,
    turnsClipRef,
    turnsRef,
    renderedTurns,
    windowStart,
    historyPagination,
    transcriptSessions,
    view,
    isNearBottom,
    isNearTop,
    scrollToBottom,
    scrollToTop,
    prepareLoadEarlier,
    toolRunActions,
    userMessageAnchors,
    navigation,
  };
}
