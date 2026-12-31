import type { SessionHistoryFailure } from "@openducktor/contracts";
import type { RuntimeReadinessState } from "../../../lib/runtime-readiness";
import type { AgentSessionState } from "../../../types/agent-orchestrator";
import type { AgentSessionReadModelLoadState } from "../../../types/agent-session-read-model";
import {
  hasLoadedSessionHistory,
  hasRenderableSessionTranscript,
} from "./session-transcript-content";

export type AgentSessionTranscriptEmptyReason = "inactive" | "sessionless" | "unavailable";
/** `refresh` reads the history of a transcript again, which has messages but misses newer ones. */
export type AgentSessionTranscriptLoadingReason = "preparing" | "history" | "refresh";

type AgentSessionTranscriptNonEmptyState =
  | { kind: "runtime_waiting" }
  | { kind: "session_loading"; reason: AgentSessionTranscriptLoadingReason }
  | { kind: "visible"; historyFailure?: SessionHistoryFailure }
  | { kind: "failed"; message: string; historyFailure?: SessionHistoryFailure };

export type AgentSessionTranscriptState =
  | { kind: "empty"; reason: AgentSessionTranscriptEmptyReason }
  | AgentSessionTranscriptNonEmptyState;

const DEFAULT_TRANSCRIPT_FAILURE = "The selected conversation could not be loaded.";

export const isAgentSessionTranscriptLoading = (
  transcriptState: AgentSessionTranscriptState,
): boolean =>
  transcriptState.kind === "runtime_waiting" || transcriptState.kind === "session_loading";

export const isAgentSessionTranscriptVisible = (
  transcriptState: AgentSessionTranscriptState,
): boolean => transcriptState.kind === "visible";

export const deriveRuntimeBoundTranscriptEmptyState = ({
  reason,
  runtimeReadinessState,
}: {
  reason: AgentSessionTranscriptEmptyReason;
  runtimeReadinessState: RuntimeReadinessState;
}): AgentSessionTranscriptState =>
  runtimeReadinessState === "ready" ? { kind: "empty", reason } : { kind: "runtime_waiting" };

export const deriveRuntimeBoundTranscriptLoadingState = ({
  reason,
  runtimeReadinessState,
}: {
  reason: AgentSessionTranscriptLoadingReason;
  runtimeReadinessState: RuntimeReadinessState;
}): AgentSessionTranscriptState =>
  runtimeReadinessState === "ready"
    ? { kind: "session_loading", reason }
    : { kind: "runtime_waiting" };

export const deriveLoadedAgentSessionTranscriptState = ({
  session,
  runtimeReadinessState,
}: {
  session: AgentSessionState;
  runtimeReadinessState: RuntimeReadinessState;
}): AgentSessionTranscriptState => {
  if (session.historyLoadState === "failed") {
    const historyFailure = session.historyLoadFailure;
    const message = historyFailure?.summary ?? DEFAULT_TRANSCRIPT_FAILURE;
    if (hasRenderableSessionTranscript(session)) {
      return historyFailure ? { kind: "visible", historyFailure } : { kind: "visible" };
    }

    return historyFailure
      ? { kind: "failed", message, historyFailure }
      : { kind: "failed", message };
  }

  const historyFailure = session.historyLoadFailure;
  // A stale transcript misses messages, so it does not open on its old ones. A transcript that is
  // on screen keeps them (see `useTranscriptStateOnScreen`), and a failed read shows them with the
  // failure.
  const missesMessages =
    (session.historyLoadState === "stale" || session.historyLoadState === "refreshing") &&
    !historyFailure;
  if (hasLoadedSessionHistory(session) && !missesMessages) {
    return historyFailure ? { kind: "visible", historyFailure } : { kind: "visible" };
  }

  return deriveRuntimeBoundTranscriptLoadingState({
    reason: missesMessages ? "refresh" : "history",
    runtimeReadinessState,
  });
};

const deriveReadModelFailureTranscriptState = (
  readModelLoadState: AgentSessionReadModelLoadState,
): AgentSessionTranscriptState | null =>
  readModelLoadState.kind === "failed"
    ? { kind: "failed", message: readModelLoadState.message }
    : null;

export const derivePendingSelectedSessionTranscriptState = ({
  readModelLoadState,
  runtimeReadinessState,
}: {
  readModelLoadState: AgentSessionReadModelLoadState;
  runtimeReadinessState: RuntimeReadinessState;
}): AgentSessionTranscriptState =>
  deriveReadModelFailureTranscriptState(readModelLoadState) ??
  deriveRuntimeBoundTranscriptLoadingState({
    reason: "preparing",
    runtimeReadinessState,
  });

export const deriveSessionlessTaskTranscriptState = ({
  readModelLoadState,
  runtimeReadinessState,
}: {
  readModelLoadState: AgentSessionReadModelLoadState;
  runtimeReadinessState: RuntimeReadinessState;
}): AgentSessionTranscriptState =>
  deriveReadModelFailureTranscriptState(readModelLoadState) ??
  (readModelLoadState.kind === "loading"
    ? deriveRuntimeBoundTranscriptLoadingState({
        reason: "preparing",
        runtimeReadinessState,
      })
    : deriveRuntimeBoundTranscriptEmptyState({
        reason: "sessionless",
        runtimeReadinessState,
      }));
