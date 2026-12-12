export type AgentSessionReadModelFailureSource = "task-records" | "live-stream";

export type AgentSessionReadModelLoadState =
  | { kind: "unavailable" }
  | {
      kind: "loading";
      workspaceId: string;
      /**
       * The failure of a live stream that a new observation has not confirmed yet. The live state
       * that the failed stream reported stays unknown until the new snapshot arrives.
       */
      liveStreamFailure?: string;
    }
  | { kind: "ready"; workspaceId: string }
  | {
      kind: "failed";
      workspaceId: string;
      message: string;
      source: AgentSessionReadModelFailureSource;
    };

export const unavailableAgentSessionReadModelLoadState: AgentSessionReadModelLoadState =
  Object.freeze({
    kind: "unavailable",
  });

export const loadingAgentSessionReadModelLoadState = (
  workspaceId: string,
): AgentSessionReadModelLoadState => ({
  kind: "loading",
  workspaceId,
});

export const readyAgentSessionReadModelLoadState = (
  workspaceId: string,
): AgentSessionReadModelLoadState => ({
  kind: "ready",
  workspaceId,
});

export const failedAgentSessionReadModelLoadState = (
  workspaceId: string,
  message: string,
  source: AgentSessionReadModelFailureSource,
): AgentSessionReadModelLoadState => ({
  kind: "failed",
  workspaceId,
  message,
  source,
});

/** The live-stream failure that no fresh snapshot has confirmed as recovered yet, else null. */
export const unresolvedLiveStreamFailure = (
  state: AgentSessionReadModelLoadState,
): string | null => {
  if (state.kind === "failed" && state.source === "live-stream") return state.message;
  if (state.kind === "loading") return state.liveStreamFailure ?? null;
  return null;
};

/**
 * The load state of a failed task-record or task-list read. An unresolved live-stream failure
 * wins, so a view cannot show the last live state as current while the stream is down. The
 * task-record failure shows after a fresh snapshot resolves the live-stream failure.
 */
export const failedTaskRecordsLoadState = ({
  workspaceId,
  message,
  liveStreamFailure,
}: {
  workspaceId: string;
  message: string;
  liveStreamFailure: string | null;
}): AgentSessionReadModelLoadState =>
  liveStreamFailure === null
    ? failedAgentSessionReadModelLoadState(workspaceId, message, "task-records")
    : failedAgentSessionReadModelLoadState(workspaceId, liveStreamFailure, "live-stream");

export const currentAgentSessionReadModelLoadState = ({
  workspaceId,
  state,
}: {
  workspaceId: string | null;
  state: AgentSessionReadModelLoadState;
}): AgentSessionReadModelLoadState => {
  if (!workspaceId) {
    return unavailableAgentSessionReadModelLoadState;
  }

  if (state.kind !== "unavailable" && state.workspaceId === workspaceId) {
    return state;
  }

  return loadingAgentSessionReadModelLoadState(workspaceId);
};
