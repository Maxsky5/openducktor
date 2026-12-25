import type {
  OpencodeRefreshTurn,
  OpencodeSessionRuntimeConnection,
} from "@openducktor/adapters-opencode-sdk";
import type { AgentSessionAuthorizedRoot, RunnerWorkspaceRef } from "@openducktor/contracts";
import { Effect } from "effect";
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
}) => ({
  refreshSnapshots: (
    scope: RunnerWorkspaceRef,
    roots?: AgentSessionAuthorizedRoot[],
  ): Effect.Effect<void, HostError> =>
    Effect.gen(function* () {
      // A live change of a session after this start wins over each read of the refresh.
      const startedAt = performance.now();
      const readStart = state.readStart();
      const done = new Set<string>();
      let failure: HostError | undefined;
      const readTurn = (
        reads: OpencodeRefreshTurn["reads"],
        linked?: AgentSessionAuthorizedRoot[],
      ) =>
        Effect.gen(function* () {
          const read = yield* Effect.tryPromise({
            try: () => connection.readSessionSources(scope, linked, { reads, startedAt }),
            catch: (cause) =>
              toHostOperationError(cause, "opencode-live-session.refresh-snapshots", {
                runtimeId,
                runnerId: scope.runnerId,
                workspaceId: scope.workspaceId,
              }),
          });
          for (const { externalSessionId } of [...read.sources, ...read.failures])
            done.add(externalSessionId);
          // The other sessions still get their turn after a failed publication.
          yield* commit("opencode-live-session.commit-refreshed-snapshots", () => ({
            value: undefined,
            changes: state.applySessionSources(scope, read, readStart),
          })).pipe(
            Effect.catch((cause) =>
              Effect.sync(() => {
                failure ??= cause;
              }),
            ),
          );
          return read.unread ?? [];
        });
      // The sessions that no client shows yet come first. A first restore has only such sessions.
      const unread = yield* readTurn((root) => state.readSnapshot(root).type === "missing", roots);
      for (const { externalSessionId } of unread) {
        // The turn of a parent also reads its children.
        if (done.has(externalSessionId)) continue;
        yield* readTurn((root) => root.externalSessionId === externalSessionId);
      }
      if (failure) return yield* Effect.fail(failure);
    }),
});
