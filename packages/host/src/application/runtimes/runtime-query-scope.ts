import {
  resolveRuntimeProfileId,
  type AgentSessionLiveReadResult,
  type AgentSessionLiveRef,
  type AgentSessionScope,
  type RepoRuntimeRef,
} from "@openducktor/contracts";
import { agentSessionRefsEqual } from "@openducktor/core";
import { Effect } from "effect";
import type { RuntimeQueryAdapter } from "../../ports/runtime-query-adapter-port";
import { runtimeQueryError, type RuntimeQueryError } from "../../ports/runtime-query-error";
import type { RuntimeQuerySessionAccess } from "../../ports/runtime-query-read-port";

/** The reads of a runtime adapter that a walk over the parents of a session uses. */
type SessionParentReads = Pick<RuntimeQueryAdapter, "readSnapshot"> & {
  readonly queries: Pick<RuntimeQueryAdapter["queries"], "resolveSessionParent">;
};

export type QueryInput = RepoRuntimeRef & {
  workingDirectory?: string;
  externalSessionId?: string;
  sessionScope?: AgentSessionScope | undefined;
};

const walkSessionParents = (
  adapter: SessionParentReads,
  startRef: AgentSessionLiveRef,
  options: {
    readonly onSnapshotError?: (cause: unknown, isStart: boolean) => RuntimeQueryError;
    readonly onCycle?: () => RuntimeQueryError;
    readonly onEnd?: () => RuntimeQueryError;
    readonly tolerateParentError?: boolean;
  },
  visit: (
    ref: AgentSessionLiveRef,
    snapshot: AgentSessionLiveReadResult,
    isStart: boolean,
  ) => Effect.Effect<"matched" | "continue", RuntimeQueryError>,
): Effect.Effect<void, RuntimeQueryError> =>
  Effect.gen(function* () {
    let ref = startRef;
    const visited = new Set([ref.externalSessionId]);
    for (let isStart = true; ; isStart = false) {
      const snapshot = options.onSnapshotError
        ? yield* adapter
            .readSnapshot(ref)
            .pipe(Effect.mapError((cause) => options.onSnapshotError!(cause, isStart)))
        : yield* adapter
            .readSnapshot(ref)
            .pipe(Effect.catch(() => Effect.succeed({ type: "missing" as const, ref })));

      if ((yield* visit(ref, snapshot, isStart)) === "matched") return;

      const parentId =
        snapshot.type === "live" && snapshot.session.parentExternalSessionId
          ? snapshot.session.parentExternalSessionId
          : options.tolerateParentError
            ? yield* adapter.queries
                .resolveSessionParent(ref)
                .pipe(Effect.catch(() => Effect.succeed(null)))
            : yield* adapter.queries.resolveSessionParent(ref);

      if (parentId === null) {
        if (options.onEnd) return yield* options.onEnd();
        return;
      }
      if (visited.has(parentId)) {
        if (options.onCycle) return yield* options.onCycle();
        return;
      }
      visited.add(parentId);
      ref = { ...startRef, externalSessionId: parentId };
    }
  });

/**
 * Checks the session of a read before the read, on the runner that has its runtime adapter. In a
 * task, the first session of the parent chain that the task records must have the role of the
 * scope and the runtime profile of the adapter. An accepted handoff to the session also belongs to
 * the task. Native parent links only lead to a stored task session; they do not grant ownership.
 */
export const requireSessionScope = (
  adapter: SessionParentReads & Pick<RuntimeQueryAdapter, "binding">,
  access: RuntimeQuerySessionAccess,
  input: QueryInput,
  operation: string,
): Effect.Effect<void, RuntimeQueryError> =>
  Effect.gen(function* () {
    if (access.kind === "staged_handoff") {
      if (access.member) return;
      return yield* runtimeQueryError(
        operation,
        input,
        "scope_mismatch",
        "The staged handoff session is unavailable. Reopen the chat and check delivery again.",
      );
    }
    if (input.externalSessionId === undefined || input.workingDirectory === undefined) return;
    const startRef: AgentSessionLiveRef = {
      ...input,
      externalSessionId: input.externalSessionId,
      workingDirectory: input.workingDirectory,
    };

    yield* walkSessionParents(
      adapter,
      startRef,
      {
        onSnapshotError: (cause, isStart) =>
          runtimeQueryError(
            operation,
            input,
            "scope_mismatch",
            isStart
              ? "Cannot verify the selected session. Reload the session list."
              : "Cannot verify the selected session parent. Reload the session list.",
            cause,
          ),
        onCycle: () =>
          runtimeQueryError(
            operation,
            input,
            "scope_mismatch",
            "The session parent chain is invalid. Reload the session list.",
          ),
        onEnd: () =>
          runtimeQueryError(
            operation,
            input,
            "scope_mismatch",
            "This task has no ownership record for the selected session. Select a session recorded for this task.",
          ),
      },
      (ownerRef, owner, isStart) =>
        Effect.gen(function* () {
          if (owner.type === "live" && !agentSessionRefsEqual(owner.session.ref, ownerRef)) {
            return yield* runtimeQueryError(
              operation,
              input,
              "scope_mismatch",
              isStart
                ? "The selected session does not match the requested repository or directory. Select the session again."
                : "The session parent belongs to a different directory. Select the matching session.",
            );
          }
          const scope = input.sessionScope;
          if (access.kind !== "task" || scope?.kind !== "workflow") return "matched";
          if (isStart && access.acceptedHandoff) return "matched";
          const record = access.records.find((entry) =>
            agentSessionRefsEqual(
              { ...entry, runnerId: input.runnerId, workspaceId: input.workspaceId },
              ownerRef,
            ),
          );
          if (!record) return "continue";
          if (record.role !== scope.role) {
            return yield* runtimeQueryError(
              operation,
              input,
              "scope_mismatch",
              "The selected session belongs to a different workflow role. Select the matching session.",
            );
          }
          if (
            resolveRuntimeProfileId(record.runtimeKind, record.runtimeProfileId) !==
            adapter.binding.runtimeProfileId
          ) {
            return yield* runtimeQueryError(
              operation,
              input,
              "scope_mismatch",
              "The selected session belongs to a different runtime profile. Select the matching session.",
            );
          }
          return "matched";
        }),
    );
  });
