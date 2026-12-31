import type {
  AgentChatRuntimePresentation,
  AgentChatTranscriptNotice,
} from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import type { AgentChatTranscriptSession } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript.types";
import type { SessionHistoryPaginationState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { isAgentSessionActivityWorking } from "@openducktor/frontend-core/lib/agent-session-activity-state";
import { useAgentChatTranscriptModel } from "@openducktor/frontend-core/sessions/transcript/use-agent-chat-transcript-model";
import {
  TranscriptSessionsContext,
  useTranscriptSessionGate,
} from "@openducktor/frontend-core/sessions/transcript/transcript-session-references";
import { readTranscriptWait } from "@openducktor/frontend-core/sessions/transcript/transcript-load-phase";
import { useTranscriptLoadPhase } from "@openducktor/frontend-core/sessions/transcript/use-transcript-load-phase";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { memo, type ReactElement, type ReactNode, useMemo, useState } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useDevicePreferences } from "@/app-shell/app-services";
import { useSessionTarget } from "@/features/session/session-target";
import { KEYBOARD_DISMISS_ON_DRAG } from "@/ui/keyboard-dismiss";
import type { JumpToLatestSignal } from "./jump-to-latest-signal";
import { createDisclosureStore, DisclosureStoreProvider } from "./rows/disclosure";
import { TranscriptArrivalsProvider } from "./transcript-arrivals-provider";
import { TranscriptEarlierEdge } from "./transcript-earlier-edge";
import { TranscriptList } from "./transcript-list";
import { EmptyTranscript, TranscriptNotice, TranscriptStartupTrace } from "./transcript-notice";
import { mobileTranscriptRows } from "./transcript-row-type";
import { selectTranscriptBody, type TranscriptBody } from "./transcript-body";
import { TranscriptSkeleton } from "./transcript-skeleton";
import { useTranscriptSkeletonExit } from "@openducktor/frontend-core/sessions/transcript/use-transcript-skeleton-exit";
import { useReducedMotion } from "react-native-reanimated";
import { DELAYED_FADE_IN, FADE_OUT } from "@/theme/tokens";

/** A skeleton shows in full after the delay and the fade of `DELAYED_FADE_IN`. */
const SKELETON_SHOWN_MS =
  Number(DELAYED_FADE_IN.animationDelay) + Number(DELAYED_FADE_IN.animationDuration);
/** The fade out of a leaving skeleton, `FADE_OUT`, and one frame to spare. */
const SKELETON_EXIT_MS = Number(FADE_OUT.animationDuration) + 20;

export type SessionTranscriptProps = {
  /** The transcript to show, or null while it loads or after it failed. */
  transcriptSession: AgentChatTranscriptSession | null;
  /** A loading, failure, or warning notice, with an action such as Retry. */
  notice: AgentChatTranscriptNotice | null;
  /** An active inline startup attempt rendered at the top of the transcript. */
  startupAttemptId?: string | null | undefined;
  isLoading: boolean;
  runtimePresentation: AgentChatRuntimePresentation;
  /** Pending approvals and questions of each Subagent session, by session key. */
  subagentPendingCountBySessionKey: Readonly<Record<string, number>>;
  onOpenSubagent: (target: AgentSessionTranscriptTarget) => void;
  /** Loads the next earlier history page when the transcript was loaded page by page. */
  onLoadEarlier?: (() => void) | null | undefined;
  /** Fires after the user sends a message. The list then jumps to the latest message. */
  latestSignal: JumpToLatestSignal;
};

/**
 * The transcript of the open session. Only the open session builds rows. A new session opens
 * at the latest message, the list follows live content at the bottom, and it keeps its place
 * when the reader scrolls up. Rows that the transcript has show at once. Rows that it waits for
 * show together in the frame that they come, after a skeleton when the wait is long.
 */
export const SessionTranscript = memo(function SessionTranscript({
  transcriptSession,
  notice,
  startupAttemptId = null,
  isLoading,
  runtimePresentation,
  subagentPendingCountBySessionKey,
  onOpenSubagent,
  onLoadEarlier = null,
  latestSignal,
}: SessionTranscriptProps): ReactElement {
  const { sessionKey, workspace } = useSessionTarget();
  const showReasoning = useDevicePreferences((state) => state.preferences.showReasoning);
  const {
    transcriptState: modelState,
    hasRowsForActiveSession,
    isTranscriptModelMissing,
    isTranscriptModelPending,
  } = useAgentChatTranscriptModel({
    session: transcriptSession,
    showThinkingMessages: showReasoning,
  });
  // Each session chip shows its final title and icon in its first frame.
  const {
    model: transcriptState,
    waiting: sessionsLoading,
    sessions: transcriptSessions,
  } = useTranscriptSessionGate({
    model: modelState,
    workspaceId: workspace.workspaceId,
    loadKey: sessionKey,
  });
  const { rows, managed } = useMemo(
    () => mobileTranscriptRows(transcriptState.rows),
    [transcriptState.rows],
  );
  const isModelPending = isTranscriptModelPending || sessionsLoading;
  // The reader's open and closed parts of this screen, which outlive the reused row views.
  const [disclosures] = useState(createDisclosureStore);
  const { view } = useTranscriptLoadPhase({
    loadKey: sessionKey,
    wait: readTranscriptWait({
      notice,
      hasRows: hasRowsForActiveSession,
      rowsBuilding: isTranscriptModelMissing,
      transcriptLoading: isLoading,
      sessionsLoading,
    }),
  });
  const body = selectTranscriptBody({
    view,
    session: transcriptSession,
    notice,
    rowCount: rows.length,
  });
  // The list opens at its latest message. Keep a failed refresh and Retry in view there.
  const historyWarning =
    body.kind === "list" && notice?.kind === "session_history_warning" ? notice : null;
  const exitingSkeletonLabel = useTranscriptSkeletonExit({
    skeletonLabel: body.kind === "skeleton" ? body.label : null,
    rowsShow: body.kind === "list",
    shownMs: SKELETON_SHOWN_MS,
    exitMs: SKELETON_EXIT_MS,
    reducedMotion: useReducedMotion(),
  });
  return (
    <DisclosureStoreProvider value={disclosures}>
      <TranscriptSessionsContext value={transcriptSessions}>
        <View style={styles.fill}>
          {historyWarning ? (
            <ScrollView style={styles.warning} keyboardShouldPersistTaps="handled">
              <TranscriptNotice notice={historyWarning} />
            </ScrollView>
          ) : null}
          {/* Before the rows, so the rows draw above the skeleton that leaves. */}
          {exitingSkeletonLabel === null ? null : (
            <TranscriptSkeleton label={exitingSkeletonLabel} exits />
          )}
          {body.kind === "list" ? (
            <TranscriptArrivalsProvider
              // A new session mounts a new list, so it opens at its latest message.
              key={sessionKey}
              rows={rows}
              isWorking={isAgentSessionActivityWorking(body.session.activityState)}
              isModelPending={isModelPending}
            >
              <TranscriptList
                rows={rows}
                managed={managed}
                activeStreamingMessageId={transcriptState.activeStreamingAssistantMessageId}
                notice={historyWarning ? null : notice}
                startupAttemptId={startupAttemptId}
                presentToolCall={runtimePresentation.presentToolCall}
                subagentPendingCountBySessionKey={subagentPendingCountBySessionKey}
                onOpenSubagent={onOpenSubagent}
                isModelPending={isModelPending}
                historyPagination={body.session.historyPagination ?? null}
                onLoadEarlier={onLoadEarlier}
                latestSignal={latestSignal}
              />
            </TranscriptArrivalsProvider>
          ) : body.kind === "emptySession" ? (
            <EmptyTranscriptScroll
              notice={notice}
              startupAttemptId={startupAttemptId}
              historyPagination={transcriptSession?.historyPagination ?? null}
              onLoadEarlier={onLoadEarlier}
            />
          ) : (
            <EmptyOrLoadingWithStartup startupAttemptId={startupAttemptId}>
              <TranscriptWithoutRows body={body} />
            </EmptyOrLoadingWithStartup>
          )}
        </View>
      </TranscriptSessionsContext>
    </DisclosureStoreProvider>
  );
});

/** The transcript while it has no rows to show: its wait, its notice, or its empty note. */
function TranscriptWithoutRows({
  body,
}: {
  body: Exclude<TranscriptBody<unknown>, { kind: "list" } | { kind: "emptySession" }>;
}): ReactElement {
  switch (body.kind) {
    case "skeleton":
      return <TranscriptSkeleton label={body.label} />;
    case "notice":
      return <TranscriptNotice notice={body.notice} />;
    case "emptyNote":
      return <EmptyTranscript />;
  }
}

function TranscriptEmptyScroll({
  startupAttemptId,
  children,
}: {
  startupAttemptId: string | null;
  children: ReactNode;
}): ReactElement {
  return (
    <ScrollView
      style={styles.fill}
      contentContainerStyle={styles.emptyContent}
      keyboardDismissMode={KEYBOARD_DISMISS_ON_DRAG}
      keyboardShouldPersistTaps="handled"
    >
      {startupAttemptId ? <TranscriptStartupTrace attemptId={startupAttemptId} /> : null}
      {children}
    </ScrollView>
  );
}

function EmptyTranscriptScroll({
  notice,
  startupAttemptId,
  historyPagination,
  onLoadEarlier,
}: {
  notice: SessionTranscriptProps["notice"];
  startupAttemptId: string | null;
  historyPagination: SessionHistoryPaginationState | null;
  onLoadEarlier: (() => void) | null;
}): ReactElement {
  const showEarlier =
    historyPagination !== null &&
    (historyPagination.hasEarlier ||
      historyPagination.loadingEarlier ||
      historyPagination.earlierError !== null);
  return (
    <TranscriptEmptyScroll startupAttemptId={startupAttemptId}>
      {showEarlier ? (
        <TranscriptEarlierEdge pagination={historyPagination} onLoadEarlier={onLoadEarlier} />
      ) : null}
      {notice ? <TranscriptNotice notice={notice} /> : null}
      {/* The work that a loading notice shows brings the messages. */}
      {notice?.severity === "loading" || startupAttemptId || showEarlier ? null : (
        <EmptyTranscript />
      )}
    </TranscriptEmptyScroll>
  );
}

function EmptyOrLoadingWithStartup({
  startupAttemptId,
  children,
}: {
  startupAttemptId: string | null;
  children: ReactElement;
}): ReactElement {
  if (!startupAttemptId) return children;
  return (
    <TranscriptEmptyScroll startupAttemptId={startupAttemptId}>{children}</TranscriptEmptyScroll>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  warning: { flexGrow: 0, maxHeight: "50%" },
  emptyContent: { flexGrow: 1 },
});
