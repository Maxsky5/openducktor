import type { OpencodeSessionRuntimeConnection } from "@openducktor/adapters-opencode-sdk";
import type { AgentSessionAuthorizedRoot, RunnerWorkspaceRef } from "@openducktor/contracts";
import { Effect } from "effect";
import { type HostError, toHostOperationError } from "../../effect/host-errors";
import type { AgentSessionLiveAdapterMutation } from "../../ports/agent-session-live-adapter-port";
import type { createOpenCodeLiveSessionState } from "./opencode-live-session-state";

type CreateOpenCodeSnapshotRefreshInput = {
  readonly runtimeId: string;
  readonly connection: Pick<OpencodeSessionRuntimeConnection, "readSessionSources">;
  readonly state: Pick<
    ReturnType<typeof createOpenCodeLiveSessionState>,
    "readStart" | "currentSessions" | "applySessionSources"
  >;
  /** The lane that applies the runtime signals in order. */
  readonly serializeRuntime: <Success>(
    effect: Effect.Effect<Success, HostError>,
  ) => Effect.Effect<Success, HostError>;
  readonly commit: (
    operation: string,
    mutation: () => AgentSessionLiveAdapterMutation<void>,
  ) => Effect.Effect<void, HostError>;
};

/**
 * Reads the sessions of a workspace checkout again. The read keeps each root whose tree is current,
 * so one new session does not read the transcript of every other session.
 */
export const createOpenCodeSnapshotRefresh =
  ({
    runtimeId,
    connection,
    state,
    serializeRuntime,
    commit,
  }: CreateOpenCodeSnapshotRefreshInput) =>
  (
    scope: RunnerWorkspaceRef,
    roots?: AgentSessionAuthorizedRoot[],
  ): Effect.Effect<void, HostError> => {
    const readSources = Effect.suspend(() => {
      const readStart = state.readStart();
      const currentSessions = state.currentSessions(scope);
      return Effect.tryPromise({
        try: () => connection.readSessionSources(scope, roots, currentSessions),
        catch: (cause) =>
          toHostOperationError(cause, "opencode-live-session.refresh-snapshots", {
            runtimeId,
            runnerId: scope.runnerId,
            workspaceId: scope.workspaceId,
          }),
      }).pipe(Effect.map((read) => ({ read, readStart })));
    });
    const commitSources = (
      { read, readStart }: Effect.Success<typeof readSources>,
      inSignalOrder: boolean,
    ) =>
      commit("opencode-live-session.commit-refreshed-snapshots", () => ({
        value: undefined,
        changes: state.applySessionSources(scope, read, readStart, inSignalOrder),
      }));
    // The signals of the events after the read wait for this lane, so none applies before the
    // sources. An import does not hold the lane, so a release does not wait for its read.
    return roots
      ? serializeRuntime(
          readSources.pipe(Effect.flatMap((sources) => commitSources(sources, true))),
        )
      : readSources.pipe(
          Effect.flatMap((sources) => serializeRuntime(commitSources(sources, false))),
        );
  };
