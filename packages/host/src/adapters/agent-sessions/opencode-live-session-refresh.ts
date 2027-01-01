import type { OpencodeSessionRuntimeConnection } from "@openducktor/adapters-opencode-sdk";
import type {
  AgentSessionAuthorizedRoot,
  AgentSessionLiveRef,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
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
    "readStart" | "readSnapshot" | "changedSince" | "applySessionSources"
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
      const read = new Set<string>();
      const failed = new Set<string>();
      let failure: HostError | undefined;
      /** Reads the tree of one linked session, or first the sessions that no client shows yet. */
      const readTurn = (root?: AgentSessionLiveRef) => {
        const applied = Promise.withResolvers<void>();
        return Effect.gen(function* () {
          const reads = (linked: AgentSessionAuthorizedRoot) =>
            root
              ? linked.externalSessionId === root.externalSessionId
              : state.readSnapshot(linked).type === "missing";
          // A session that changes after this keeps its live state. The read of it does not count.
          const readStart = state.readStart();
          const result = yield* Effect.tryPromise({
            try: () =>
              connection.readSessionSources(scope, root ? undefined : roots, {
                reads,
                read,
                failed,
                applied: applied.promise,
              }),
            catch: (cause) =>
              toHostOperationError(cause, "opencode-live-session.refresh-snapshots", {
                runtimeId,
                runnerId: scope.runnerId,
                workspaceId: scope.workspaceId,
              }),
          });
          let changed = false;
          // The other sessions still get their turn after a failed publication.
          yield* commit("opencode-live-session.commit-refreshed-snapshots", () => {
            changed = root !== undefined && state.changedSince(root, readStart);
            return {
              value: undefined,
              changes: state.applySessionSources(scope, result, readStart),
            };
          }).pipe(
            Effect.catch((cause) =>
              Effect.sync(() => {
                failure ??= cause;
              }),
            ),
          );
          for (const { externalSessionId } of result.failures) failed.add(externalSessionId);
          if (!changed)
            for (const { externalSessionId } of result.sources) read.add(externalSessionId);
          return { changed, unread: result.unread ?? [] };
        }).pipe(Effect.ensuring(Effect.sync(() => applied.resolve())));
      };
      // A first restore has only sessions that no client shows yet, so it has one turn.
      const { unread } = yield* readTurn();
      const queue = unread
        .filter((root) => state.readSnapshot(root).type !== "missing")
        .map((root) => ({ root, last: false }));
      for (const { root, last } of queue) {
        // The turn of a parent also reads its children.
        if (read.has(root.externalSessionId) || failed.has(root.externalSessionId)) continue;
        const { changed } = yield* readTurn(root);
        // One more read comes after the other sessions. A session that never rests stays live.
        if (changed && !last) queue.push({ root, last: true });
      }
      if (failure) return yield* Effect.fail(failure);
    }),
});
