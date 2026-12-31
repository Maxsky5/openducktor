import {
  getAgentSessionActivityStateFromSession,
  isAgentSessionActivityWorking,
} from "@openducktor/frontend-core/lib/agent-session-activity-state";
import type { RuntimeReadinessState } from "@openducktor/frontend-core/lib/runtime-readiness";
import { getSessionMessageCount } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import { hasLoadedSessionHistory } from "@openducktor/frontend-core/sessions/agent-orchestrator/transcript/session-transcript-content";
import {
  type AgentSessionTranscriptState,
  deriveLoadedAgentSessionTranscriptState,
  derivePendingSelectedSessionTranscriptState,
  deriveRuntimeBoundTranscriptLoadingState,
  isAgentSessionTranscriptLoading,
} from "@openducktor/frontend-core/sessions/agent-orchestrator/transcript/session-transcript-state";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentSessionReadModelLoadState } from "@openducktor/frontend-core/types/agent-session-read-model";

/** A previous history read exists, but live coverage or a new read must confirm it. */
export const historyNeedsRefresh = (session: AgentSessionState): boolean =>
  hasLoadedSessionHistory(session) && session.historyLoadState !== "loaded";

/** A partial live tail before the first history read is not a cached conversation. */
export const hasCachedTranscript = (session: AgentSessionState): boolean =>
  hasLoadedSessionHistory(session) && getSessionMessageCount(session) > 0;

/** Keep the current session's rows mounted during replay and the history read that fills a gap. */
export const deriveLiveTranscriptState = ({
  session,
  faultMessage,
  readModelLoadState,
  runtimeReadinessState,
  resuming,
}: {
  session: AgentSessionState | null;
  faultMessage: string | null;
  readModelLoadState: AgentSessionReadModelLoadState;
  runtimeReadinessState: RuntimeReadinessState;
  resuming: boolean;
}): AgentSessionTranscriptState & { refreshing?: true } => {
  if (session) {
    const waitingForReplay =
      resuming && isAgentSessionActivityWorking(getAgentSessionActivityStateFromSession(session));
    const verifyingHistory =
      !session.historyLoadFailure &&
      (historyNeedsRefresh(session) || (waitingForReplay && session.historyLoadState === "loaded"));
    if (verifyingHistory && hasCachedTranscript(session)) {
      // SessionLoaders and the runtime notice show why the refresh stopped.
      if (
        readModelLoadState.kind === "failed" ||
        faultMessage ||
        runtimeReadinessState === "blocked"
      )
        return { kind: "visible" };
      return { kind: "visible", refreshing: true };
    }
    const loaded = verifyingHistory
      ? deriveRuntimeBoundTranscriptLoadingState({ reason: "history", runtimeReadinessState })
      : deriveLoadedAgentSessionTranscriptState({ session, runtimeReadinessState });
    if (readModelLoadState.kind !== "failed" || !isAgentSessionTranscriptLoading(loaded)) {
      return loaded;
    }
    return derivePendingSelectedSessionTranscriptState({
      readModelLoadState,
      runtimeReadinessState,
    });
  }
  if (faultMessage) return { kind: "failed", message: faultMessage };
  return derivePendingSelectedSessionTranscriptState({ readModelLoadState, runtimeReadinessState });
};

const EMPTY_COUNTS: Readonly<Record<string, number>> = Object.freeze({});

/** Adds the pending approvals and questions of each Subagent session. */
export const mergePendingCounts = (
  approvals: Readonly<Record<string, number>>,
  questions: Readonly<Record<string, number>>,
): Readonly<Record<string, number>> => {
  const keys = new Set([...Object.keys(approvals), ...Object.keys(questions)]);
  if (keys.size === 0) return EMPTY_COUNTS;
  return Object.fromEntries(
    Array.from(keys, (key) => [key, (approvals[key] ?? 0) + (questions[key] ?? 0)]),
  );
};
