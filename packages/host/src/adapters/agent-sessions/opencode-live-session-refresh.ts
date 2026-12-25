import type { OpencodeSessionRuntimeConnection } from "@openducktor/adapters-opencode-sdk";
import type {
  AgentSessionAuthorizedRoot,
  AgentSessionLiveRef,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { runnerWorkspaceScopeOf } from "../../application/agent-sessions/runner-workspace-scope";
import { toHostOperationError, type HostError } from "../../effect/host-errors";
import type { AgentSessionLiveAdapterMutation } from "../../ports/agent-session-live-adapter-port";
import type { createOpenCodeLiveSessionState } from "./opencode-live-session-state";

/** Reads the linked OpenCode sessions again, one session tree for each turn of the live events. */
export const createOpenCodeSnapshotRefresh = ({
  runtimeId,
  connection,
  state,
  commit,
}: {
  runtimeId: string;
  connection: Pick<OpencodeSessionRuntimeConnection, "readSessionSources">;
  state: Pick<
    ReturnType<typeof createOpenCodeLiveSessionState>,
    "readStart" | "readSnapshot" | "applySessionSources"
  >;
  /** Applies a change in the order of the live events. */
  commit: (
    operation: string,
    mutation: () => AgentSessionLiveAdapterMutation<void>,
  ) => Effect.Effect<void, HostError>;
}) => {
  /** A live change of a session during the turn wins over the read of that session. */
  const refreshTurn = (
    scope: RunnerWorkspaceRef,
    reads: (root: AgentSessionAuthorizedRoot) => boolean,
    roots?: AgentSessionAuthorizedRoot[],
  ) =>
    Effect.gen(function* () {
      const readStart = state.readStart();
      const read = yield* Effect.tryPromise({
        try: () => connection.readSessionSources(scope, roots, reads),
        catch: (cause) =>
          toHostOperationError(cause, "opencode-live-session.refresh-snapshots", {
            runtimeId,
            runnerId: scope.runnerId,
            workspaceId: scope.workspaceId,
          }),
      });
      yield* commit("opencode-live-session.commit-refreshed-snapshots", () => ({
        value: undefined,
        changes: state.applySessionSources(scope, read, readStart),
      }));
      return read;
    });

  /** Reads one linked session and its children. */
  const refreshSession = (ref: AgentSessionLiveRef) =>
    refreshTurn(
      runnerWorkspaceScopeOf(ref),
      (linked) => linked.externalSessionId === ref.externalSessionId,
    );

  const refreshSnapshots = (
    scope: RunnerWorkspaceRef,
    roots?: AgentSessionAuthorizedRoot[],
  ): Effect.Effect<void, HostError> =>
    Effect.gen(function* () {
      // The sessions that no client shows yet come first. A first restore has only such sessions.
      const { sources, unread = [] } = yield* refreshTurn(
        scope,
        (root) => state.readSnapshot(root).type === "missing",
        roots,
      );
      const done = new Set(sources.map((source) => source.externalSessionId));
      for (const ref of unread) {
        // The turn of a parent also reads its children.
        if (done.has(ref.externalSessionId)) continue;
        const read = yield* refreshSession(ref);
        for (const source of read.sources) done.add(source.externalSessionId);
      }
    });

  return { refreshSession, refreshSnapshots };
};
