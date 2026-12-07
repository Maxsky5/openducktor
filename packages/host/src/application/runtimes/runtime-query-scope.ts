import {
  resolveRuntimeProfileId,
  type AgentSessionLiveReadResult,
  type AgentSessionLiveRef,
  type AgentSessionScope,
  type RepoRuntimeRef,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { agentSessionRefsEqual } from "@openducktor/core";
import { Effect } from "effect";
import type {
  AgentSessionLiveAdapterPort,
  AgentSessionLiveAdapterRegistryPort,
} from "../../ports/agent-session-live-adapter-port";
import { runtimeQueryError, type RuntimeQueryError } from "../../ports/runtime-query-error";
import type { TaskReader } from "../../ports/task-repository-ports";
import {
  createSessionProfileResolver,
  type SessionProfileIdLookup,
} from "../agent-sessions/session-profile-resolver";

export type QueryInput = RepoRuntimeRef & {
  workingDirectory?: string;
  externalSessionId?: string;
  sessionScope?: AgentSessionScope | undefined;
};

type TaskMetadata = Effect.Success<ReturnType<TaskReader["getTaskMetadata"]>>;

const walkSessionParents = (
  adapter: AgentSessionLiveAdapterPort,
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
 * Resolve the owning runtime profile of a session or its ancestor chain from persisted records
 * or live adapter snapshots.
 */
export const resolveSessionOwnerProfileId = (
  dependencies: {
    adapterRegistry: AgentSessionLiveAdapterRegistryPort;
    resolveSessionProfileId?: SessionProfileIdLookup | undefined;
  },
  input: RepoRuntimeRef & {
    externalSessionId: string;
    workingDirectory?: string | undefined;
  },
  operation: string,
): Effect.Effect<RuntimeProfileId | undefined, RuntimeQueryError> =>
  createSessionProfileResolver({
    lookupPersisted: dependencies.resolveSessionProfileId,
  })
    .findOwnerProfileId(input, {
      adapterRegistry: dependencies.adapterRegistry,
      probeParents: true,
    })
    .pipe(
      Effect.map((profileId) => profileId ?? undefined),
      Effect.mapError((cause) =>
        runtimeQueryError(operation, input, "runtime_unavailable", cause.message, cause),
      ),
    );

/**
 * Check session identity and workflow ownership without binding the session.
 * Native parent links must lead to a stored task session; they do not grant ownership.
 */
export const requireSessionScope = (
  taskReader: Pick<TaskReader, "getTaskMetadata">,
  adapter: AgentSessionLiveAdapterPort,
  input: QueryInput,
  operation: string,
  isAcceptedHandoffMember?: (ref: AgentSessionLiveRef, scope: AgentSessionScope) => boolean,
): Effect.Effect<void, RuntimeQueryError> =>
  Effect.gen(function* () {
    if (input.externalSessionId === undefined || input.workingDirectory === undefined) return;
    const startRef: AgentSessionLiveRef = {
      ...input,
      externalSessionId: input.externalSessionId,
      workingDirectory: input.workingDirectory,
    };
    let metadata: TaskMetadata | undefined;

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
          if (input.sessionScope?.kind !== "workflow") return "matched";
          const scope = input.sessionScope;
          if (isStart && isAcceptedHandoffMember?.(ownerRef, scope)) return "matched";
          metadata ??= yield* taskReader
            .getTaskMetadata({
              workspaceId: scope.workspaceId,
              repoPath: input.repoPath,
              taskId: scope.taskId,
            })
            .pipe(
              Effect.mapError((cause) =>
                runtimeQueryError(
                  operation,
                  input,
                  "scope_mismatch",
                  "Cannot read this task's session ownership records. Reload the task.",
                  cause,
                ),
              ),
            );
          const record = metadata.agentSessions.find((entry) =>
            agentSessionRefsEqual({ ...entry, repoPath: input.repoPath }, ownerRef),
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
