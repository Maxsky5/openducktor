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

export type SessionReadModelLoadStates = {
  sessionReadModelLoadState: AgentSessionReadModelLoadState;
  /** The saved session records of the workspace. No runner is needed to read them. */
  recordsLoadState?: AgentSessionReadModelLoadState;
  /** The records and the live stream of each online runner. */
  runnerLoadStates?: ReadonlyMap<string, AgentSessionReadModelLoadState>;
};

/** Without a stream, only the saved records can tell if a session of the runner exists. */
export const sessionReadModelForRunner = (
  { sessionReadModelLoadState, recordsLoadState, runnerLoadStates }: SessionReadModelLoadStates,
  runnerId: string | null | undefined,
): AgentSessionReadModelLoadState => {
  if (!runnerId || !runnerLoadStates) return sessionReadModelLoadState;
  const state = runnerLoadStates.get(runnerId);
  if (state) return state;
  return recordsLoadState && recordsLoadState.kind !== "ready"
    ? recordsLoadState
    : unavailableAgentSessionReadModelLoadState;
};

/** Navigation can use saved records when any runner is ready, or all are offline. */
export function sessionReadModelLoadStates(
  records: AgentSessionReadModelLoadState,
  streams: ReadonlyMap<string, AgentSessionReadModelLoadState>,
): SessionReadModelLoadStates {
  if (records.kind === "unavailable") return { sessionReadModelLoadState: records };
  const runnerLoadStates = new Map<string, AgentSessionReadModelLoadState>();
  for (const [runnerId, stream] of streams) {
    if (stream.kind === "unavailable" || stream.workspaceId !== records.workspaceId) continue;
    // Only a new snapshot on this runner can clear its failure, even through a task read retry.
    const failure = unresolvedLiveStreamFailure(stream);
    const state =
      records.kind === "failed" && failure !== null
        ? failedAgentSessionReadModelLoadState(records.workspaceId, failure, "live-stream")
        : records.kind === "failed" || stream.kind === "ready"
          ? records
          : stream;
    runnerLoadStates.set(runnerId, state);
  }
  const states = Array.from(runnerLoadStates.values());
  const sessionReadModelLoadState =
    states.find((state) => state.kind === "ready") ??
    states.find((state) => state.kind === "loading") ??
    states[0] ??
    records;
  return { sessionReadModelLoadState, recordsLoadState: records, runnerLoadStates };
}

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
