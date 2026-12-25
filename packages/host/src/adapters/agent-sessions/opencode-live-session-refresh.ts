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
      const refreshStartedAt = performance.now();
      const refreshStart = state.readStart();
      const read = new Set<string>();
      const failed = new Set<string>();
      let failure: HostError | undefined;
      const readTurn = (
        reads: OpencodeRefreshTurn["reads"],
        linked?: AgentSessionAuthorizedRoot[],
      ) =>
        Effect.gen(function* () {
          // A command after this can be newer than the read, or add a session that is not in it.
          const requested = state.readStart();
          // Only a live event after the start of the turn is newer than the read.
          let turnStart = requested;
          const onStart = () => {
            turnStart = state.readStart();
          };
          const turn = { reads, read, failed, refreshStartedAt, onStart };
          const result = yield* Effect.tryPromise({
            try: () => connection.readSessionSources(scope, linked, turn),
            catch: (cause) =>
              toHostOperationError(cause, "opencode-live-session.refresh-snapshots", {
                runtimeId,
                runnerId: scope.runnerId,
                workspaceId: scope.workspaceId,
              }),
          });
          for (const { externalSessionId } of result.sources) read.add(externalSessionId);
          for (const { externalSessionId } of result.failures) failed.add(externalSessionId);
          // The other sessions still get their turn after a failed publication.
          yield* commit("opencode-live-session.commit-refreshed-snapshots", () => ({
            value: undefined,
            changes: state.applySessionSources(scope, result, turnStart, refreshStart, requested),
          })).pipe(
            Effect.catch((cause) =>
              Effect.sync(() => {
                failure ??= cause;
              }),
            ),
          );
          return result.unread ?? [];
        });
      // The sessions that no client shows yet come first. A first restore has only such sessions.
      const unread = yield* readTurn((root) => state.readSnapshot(root).type === "missing", roots);
      for (const { externalSessionId } of unread) {
        // The turn of a parent also reads its children.
        if (read.has(externalSessionId) || failed.has(externalSessionId)) continue;
        yield* readTurn((root) => root.externalSessionId === externalSessionId);
      }
      if (failure) return yield* Effect.fail(failure);
    }),
});
