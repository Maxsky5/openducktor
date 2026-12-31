import { useSessionTranscript } from "./use-session-transcript";
import { useRuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { matchesAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import { isAgentSessionTranscriptLoading } from "@openducktor/frontend-core/sessions/agent-orchestrator/transcript/session-transcript-state";
import { useRuntimeTranscriptNoticeActions } from "@openducktor/frontend-core/sessions/readonly-transcript/use-runtime-transcript-notice-actions";
import { useRuntimeTranscriptSessionHistory } from "@openducktor/frontend-core/sessions/readonly-transcript/use-runtime-transcript-session-history";
import { deriveAgentChatReadiness } from "@openducktor/frontend-core/sessions/send/agent-chat-readiness";
import { resolveAgentChatRuntimePresentation } from "@openducktor/frontend-core/sessions/send/agent-chat-runtime-presentation";
import type { AgentChatTranscriptNoticeAction } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import {
  useAgentOperationsContext,
  useAgentSessionReadModelStateContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { useWorkspaceSessionPendingFirstMessage } from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import { useAgentSession } from "@openducktor/frontend-core/sessions/session-store-hooks";
import { resolveAgentChatTranscriptPresentation } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-presentation";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { useAgentChatPresentation } from "@openducktor/frontend-core/sessions/transcript/use-agent-chat-presentation";
import { useFailedTranscriptAction } from "@openducktor/frontend-core/sessions/transcript/use-failed-transcript-action";
import type {
  AgentApprovalRequest,
  AgentQuestionRequest,
  AgentSessionIdentity,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import { type ReactElement, useCallback, useDeferredValue, useMemo } from "react";
import { useCommandGate, useResuming } from "@/host-session/active-session-context";
import { useRetryOnReconnect } from "@/host-session/use-retry-on-reconnect";
import { SessionNoticeRow } from "./session-notice-row";
import {
  historyNeedsRefresh,
  mergePendingCounts,
  deriveLiveTranscriptState,
} from "./session-transcript-state";
import { useSessionRuntimeReadiness, useSessionTarget } from "./session-target";
import type { JumpToLatestSignal } from "./transcript/jump-to-latest-signal";
import { SessionTranscript } from "./transcript/session-transcript";
import { useSessionSkills } from "./use-session-skills";

const NO_APPROVALS: readonly AgentApprovalRequest[] = Object.freeze([]);
const NO_QUESTIONS: readonly AgentQuestionRequest[] = Object.freeze([]);
const NO_COUNTS: Readonly<Record<string, number>> = Object.freeze({});

type SourceProps = {
  latestSignal: JumpToLatestSignal;
  onOpenSubagent: (target: AgentSessionTranscriptTarget) => void;
  startupAttemptId?: string | null | undefined;
};

/** A notice action that waits for the host connection. */
const gatedAction = (
  action: AgentChatTranscriptNoticeAction | null,
  gateOpen: boolean,
): AgentChatTranscriptNoticeAction | null =>
  action && !gateOpen ? { ...action, disabled: true } : action;

const useRuntimePresentation = (runtimeKind: AgentSessionIdentity["runtimeKind"]) => {
  const { runtimeDefinitions } = useRuntimeDefinitionsContext();
  return useMemo(
    () =>
      resolveAgentChatRuntimePresentation({
        runtimeDefinitions,
        runtimeKind,
      }),
    [runtimeDefinitions, runtimeKind],
  );
};

/**
 * The transcript of a live session. Only the open session builds transcript rows; this
 * component is the one view that renders again on each streamed change.
 */
export function LiveSessionTranscript({
  latestSignal,
  onOpenSubagent,
  startupAttemptId = null,
}: SourceProps): ReactElement {
  const target = useSessionTarget();
  const runtimeReadiness = useSessionRuntimeReadiness();
  const { open: gateOpen } = useCommandGate();
  const { identity, sessionKey, sessionScope } = target;
  const { workspaceId } = target.workspace;
  const liveSession = useAgentSession(identity);
  // The transcript renders after more urgent work, so a burst of streamed changes renders once. The
  // first render, a change of session and a change of history coverage show at once.
  const deferredSession = useDeferredValue(liveSession);
  // A send shows its message at once, so it does not wait for the deferred render.
  const session =
    matchesAgentSessionIdentity(deferredSession, identity) &&
    liveSession?.historyLoadState === deferredSession.historyLoadState &&
    (liveSession.pendingSubmissionId === undefined ||
      deferredSession.pendingSubmissionId === liveSession.pendingSubmissionId)
      ? deferredSession
      : liveSession;
  const pendingFirstMessage = useWorkspaceSessionPendingFirstMessage(
    target.workspace.workspaceId,
    target.owner.kind === "chat" ? target.owner.record.id : null,
  );
  const readModel = useAgentSessionReadModelStateContext(identity.runnerId);
  const { loadAgentSessionHistory, loadEarlierAgentSessionHistory } = useAgentOperationsContext();
  const canLoadEarlier = gateOpen && session !== null && !historyNeedsRefresh(session);
  const onLoadEarlier = useCallback(() => {
    if (!canLoadEarlier) return;
    void loadEarlierAgentSessionHistory(identity);
  }, [canLoadEarlier, identity, loadEarlierAgentSessionHistory]);
  const fault = readModel.getSessionFault(identity);
  const resuming = useResuming();
  const transcriptState = deriveLiveTranscriptState({
    session,
    faultMessage: fault?.message ?? null,
    readModelLoadState: readModel.sessionReadModelLoadState,
    runtimeReadinessState: runtimeReadiness.state,
    resuming,
  });
  const skills = useSessionSkills();
  const handoffTranscript = useSessionTranscript(session);
  const presentation = useAgentChatPresentation({
    session: handoffTranscript,
    sessionIdentity: identity,
    pendingApprovals: session?.pendingApprovals ?? NO_APPROVALS,
    pendingQuestions: session?.pendingQuestions ?? NO_QUESTIONS,
    skills,
    runtimeReadiness,
  });
  const recovery = useFailedTranscriptAction({
    scopeKey: workspaceId,
    transcriptState,
    identity,
    hasLoadedSession: session !== null,
    observationFailed: readModel.sessionReadModelLoadState.kind === "failed" || fault !== null,
    observationPending: readModel.sessionReadModelLoadState.kind === "loading",
    loadHistory: loadAgentSessionHistory,
    reloadReadModel: readModel.reloadSessionReadModel,
  });
  useRetryOnReconnect(gateOpen, recovery.action?.onAction ?? null);
  const readiness = deriveAgentChatReadiness({
    transcriptState,
    runtimeReadiness,
    runtimeBlockedAction: gatedAction(presentation.runtimeBlockedAction, gateOpen),
    failedTranscriptAction: gatedAction(recovery.action, gateOpen),
  });
  const transcriptTarget = useMemo(() => ({ ...identity, sessionScope }), [identity, sessionScope]);
  const transcript = resolveAgentChatTranscriptPresentation({
    workspaceId,
    sessionKey,
    session: presentation.transcriptSession,
    target: transcriptTarget,
    state: transcriptState,
    notice: readiness.transcriptNotice,
  });
  const runtimePresentation = useRuntimePresentation(identity.runtimeKind);
  const pendingCounts = useMemo(
    () =>
      mergePendingCounts(
        presentation.subagentPendingApprovalCountBySessionKey,
        presentation.subagentPendingQuestionCountBySessionKey,
      ),
    [
      presentation.subagentPendingApprovalCountBySessionKey,
      presentation.subagentPendingQuestionCountBySessionKey,
    ],
  );
  return (
    <>
      {transcriptState.refreshing ? (
        <SessionNoticeRow tone="info">
          Refreshing conversation… Showing cached messages.
        </SessionNoticeRow>
      ) : null}
      <SessionTranscript
        transcriptSession={transcript.session}
        notice={transcript.notice}
        startupAttemptId={startupAttemptId}
        pendingFirstMessage={pendingFirstMessage}
        isLoading={isAgentSessionTranscriptLoading(transcriptState)}
        runtimePresentation={runtimePresentation}
        subagentPendingCountBySessionKey={pendingCounts}
        onOpenSubagent={onOpenSubagent}
        onLoadEarlier={canLoadEarlier ? onLoadEarlier : null}
        latestSignal={latestSignal}
      />
    </>
  );
}

/**
 * The transcript of a Read-only Session View, such as a Subagent session. It reads the runtime
 * history when the session store does not follow the session live.
 */
export function ReadOnlySessionTranscript({
  latestSignal,
  onOpenSubagent,
}: SourceProps): ReactElement {
  const target = useSessionTarget();
  const runtimeReadiness = useSessionRuntimeReadiness();
  const history = useRuntimeTranscriptSessionHistory({
    isOpen: true,
    workspaceId: target.workspace.workspaceId,
    target: {
      ...target.identity,
      runtimeProfileId: target.runtimeProfileId,
      sessionScope: target.sessionScope,
    },
    runtimeReadinessState: runtimeReadiness.state,
    liveSession: useAgentSession(target.identity),
  });
  return (
    <HistoryTranscript
      latestSignal={latestSignal}
      onOpenSubagent={onOpenSubagent}
      history={history}
    />
  );
}

type HistoryProps = SourceProps & {
  history: ReturnType<typeof useRuntimeTranscriptSessionHistory>;
};

export function ArchivedSessionTranscript({ history, ...props }: HistoryProps) {
  const session = useSessionTranscript(null);
  return <HistoryTranscript {...props} history={{ ...history, session }} />;
}

function HistoryTranscript({ history, latestSignal, onOpenSubagent }: HistoryProps) {
  const target = useSessionTarget();
  const runtimeReadiness = useSessionRuntimeReadiness();
  const { open: gateOpen } = useCommandGate();
  const { identity, runtimeProfileId, sessionKey, sessionScope } = target;
  const { workspaceId } = target.workspace;
  const transcriptTarget = useMemo(
    () => ({ ...identity, runtimeProfileId, sessionScope }),
    [identity, runtimeProfileId, sessionScope],
  );
  const { runtimeBlockedAction, failedTranscriptAction, catalogSurfaceFailure } =
    useRuntimeTranscriptNoticeActions(history, runtimeReadiness);
  const readiness = deriveAgentChatReadiness({
    transcriptState: history.transcriptState,
    runtimeReadiness,
    runtimeBlockedAction,
    failedTranscriptAction: gatedAction(failedTranscriptAction, gateOpen),
    catalogSurfaceFailure: catalogSurfaceFailure && {
      ...catalogSurfaceFailure,
      action: gatedAction(catalogSurfaceFailure.action, gateOpen),
    },
  });
  const transcript = resolveAgentChatTranscriptPresentation({
    workspaceId,
    sessionKey,
    session: history.session,
    target: transcriptTarget,
    state: history.transcriptState,
    notice: readiness.transcriptNotice,
  });
  const runtimePresentation = useRuntimePresentation(identity.runtimeKind);
  return (
    <SessionTranscript
      transcriptSession={transcript.session}
      notice={transcript.notice}
      isLoading={isAgentSessionTranscriptLoading(history.transcriptState)}
      runtimePresentation={runtimePresentation}
      subagentPendingCountBySessionKey={NO_COUNTS}
      onOpenSubagent={onOpenSubagent}
      onLoadEarlier={gateOpen ? history.loadEarlierHistory : null}
      latestSignal={latestSignal}
    />
  );
}
