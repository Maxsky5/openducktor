import {
  defaultRuntimeProfileId,
  type AgentMessageTarget,
  type AgentSessionScope,
  type RepoRuntimeRef,
  type RuntimeDescriptor,
  type RuntimeInstanceSummary,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { hasNestedNodeErrorCode } from "../../effect/host-errors";
import type {
  AgentRuntimeQueryAdapterPort,
  AgentRuntimeQueryPort,
  NativeAgentRuntimeQueries,
} from "../../ports/agent-runtime-query-port";
import type {
  AgentSessionLiveAdapterPort,
  AgentSessionLiveAdapterRegistryPort,
} from "../../ports/agent-session-live-adapter-port";
import type { GitPort } from "../../ports/git-port";
import type { AgentSessionTurnStorePort } from "../../ports/agent-session-turn-store-port";
import type { RuntimeRegistryPort } from "../../ports/runtime-registry-port";
import type { TaskReader } from "../../ports/task-repository-ports";
import type { TaskSessionLifecycleCoordinator } from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { resolveRepoPath } from "./runtime-request-resolution";
import { toCatalogResponse } from "./agent-runtime-catalog-response";
import { applySavedTurns } from "./session-history-saved-turns";
import {
  requireSessionScope,
  resolveSessionOwnerProfileId,
  type QueryInput,
} from "./runtime-query-scope";
import { requireRuntimeWorkingDirectory } from "./runtime-working-directory";
import type { WorkspaceCheckoutGitPort } from "../git/workspace-checkout";
import {
  requireManagedHistoryDirectory,
  type RuntimeHistoryWorkingDirectoryDependencies,
} from "./runtime-history-working-directory";
import { runtimeQueryError, type RuntimeQueryError } from "../../ports/runtime-query-error";
import type { DeniedToolPartRecords } from "../agent-sessions/denied-tool-part-records";
import type { SessionProfileIdLookup } from "../agent-sessions/session-profile-resolver";
import type { HostError } from "../../effect/host-errors";

export type AgentRuntimeQueryDependencies = RuntimeHistoryWorkingDirectoryDependencies & {
  adapterRegistry: AgentSessionLiveAdapterRegistryPort;
  sessionTurns: Pick<AgentSessionTurnStorePort, "listTurns">;
  runtimeRegistry: Pick<RuntimeRegistryPort, "requireReady">;
  gitPort: Pick<GitPort, "canonicalizePath" | "isGitRepository"> & WorkspaceCheckoutGitPort;
  taskReader: Pick<TaskReader, "getTaskMetadata">;
  worktreeReads: Pick<TaskSessionLifecycleCoordinator, "runWorktreeRead">;
  /** The live denials that runtime history does not keep. */
  deniedToolParts: Pick<DeniedToolPartRecords, "apply">;
  isAcceptedHandoffMember?: Parameters<typeof requireSessionScope>[4];
  isStagedHandoffMember?: ((ref: AgentMessageTarget) => boolean) | undefined;
  resolveSessionProfileId?: SessionProfileIdLookup | undefined;
  projectHandoffHistory?: (
    input: Parameters<AgentRuntimeQueryPort["loadSessionHistory"]>[0],
    history: import("@openducktor/contracts").AgentSessionHistoryMessage[],
  ) => Effect.Effect<import("@openducktor/contracts").AgentSessionHistoryMessage[], HostError>;
};

type QueryMethod = keyof NativeAgentRuntimeQueries;
type LoadSessionHistory = AgentRuntimeQueryPort["loadSessionHistory"];
type StagedHandoffHistoryInput = Parameters<LoadSessionHistory>[0] & AgentMessageTarget;
type AgentRuntimeQueryService = AgentRuntimeQueryPort & {
  loadStagedHandoffHistory: (input: StagedHandoffHistoryInput) => ReturnType<LoadSessionHistory>;
};

/**
 * Hold the worktree read guard until the query finishes and the host checks its runtime binding again.
 * A replaced runtime must not supply data for its replacement.
 */
export const createAgentRuntimeQueryService = (
  dependencies: AgentRuntimeQueryDependencies,
): AgentRuntimeQueryService => {
  const read = <Input extends QueryInput, Result>(
    method: QueryMethod,
    input: Input,
    invoke: (
      queries: AgentRuntimeQueryAdapterPort,
      input: Input,
      runtime: RuntimeInstanceSummary,
    ) => Effect.Effect<Result, RuntimeQueryError>,
    authorize?: (input: Input) => Effect.Effect<void, RuntimeQueryError>,
  ): Effect.Effect<Result, RuntimeQueryError> =>
    Effect.gen(function* () {
      const repoPath = yield* resolveRepoPath(dependencies.gitPort, input.repoPath).pipe(
        Effect.mapError((cause) =>
          runtimeQueryError(
            method,
            input,
            "scope_mismatch",
            "The selected repository is missing or inaccessible. Check the repository path.",
            cause,
          ),
        ),
      );
      const request = { ...input, repoPath };
      const directory = input.workingDirectory ?? repoPath;
      const directoryFailure = (cause: unknown) =>
        runtimeQueryError(
          method,
          request,
          "scope_mismatch",
          "The working directory is missing, inaccessible, or outside the selected workspace. Select an existing workspace directory.",
          cause,
        );
      return yield* dependencies.worktreeReads.runWorktreeRead(
        directory,
        Effect.gen(function* () {
          const readsRemovedWorktree = yield* requireRuntimeWorkingDirectory(dependencies, {
            sessionScope: input.sessionScope,
            repoPath,
            workingDirectory: directory,
          }).pipe(
            Effect.as(false),
            Effect.catchTag("HostOperationError", (cause) =>
              !authorize &&
              readsSavedSession(method) &&
              input.sessionScope?.kind === "workflow" &&
              hasNestedNodeErrorCode(cause, "ENOENT")
                ? Effect.succeed(true)
                : Effect.fail(cause),
            ),
            Effect.mapError(directoryFailure),
          );
          const { runtime, adapter } = yield* resolveAdapter(request, method);
          if (!supportsQuery(runtime.descriptor, method)) {
            return yield* runtimeQueryError(
              method,
              request,
              "unsupported_operation",
              `${runtime.descriptor.label} does not support this read.`,
            );
          }
          yield* authorize
            ? authorize(request)
            : requireSessionScope(
                dependencies.taskReader,
                adapter,
                request,
                method,
                dependencies.isAcceptedHandoffMember,
              );
          if (readsRemovedWorktree) {
            yield* requireManagedHistoryDirectory(dependencies, {
              sessionScope: input.sessionScope,
              repoPath,
              workingDirectory: directory,
            }).pipe(Effect.mapError(directoryFailure));
          }
          const result = yield* invoke(adapter.queries, request, runtime);
          const current = yield* requireAdapterBinding(
            request,
            method,
            adapter.binding.runtimeProfileId,
          );
          if (current.adapter !== adapter) {
            return yield* runtimeQueryError(
              method,
              request,
              "runtime_unavailable",
              "The runtime changed during this read. Reload the runtime data.",
            );
          }
          return result;
        }),
      );
    });

  return {
    loadRuntimeCatalog: (input) =>
      read("loadRuntimeCatalog", input, (queries, request, runtime) =>
        queries
          .loadRuntimeCatalog(request)
          .pipe(Effect.map((catalogRead) => toCatalogResponse(catalogRead, runtime))),
      ),
    searchFiles: (input) =>
      read("searchFiles", input, (queries, request) => queries.searchFiles(request)),
    loadSessionHistory: (input) =>
      read("loadSessionHistory", input, (queries, request, runtime) =>
        Effect.all(
          [
            queries
              .loadSessionHistory(request)
              .pipe(
                Effect.map((history) =>
                  dependencies.deniedToolParts.apply(request, history, request.limit !== undefined),
                ),
              ),
            dependencies.sessionTurns
              .listTurns({
                runtimeKind: request.runtimeKind,
                externalSessionId: request.externalSessionId,
              })
              .pipe(
                Effect.mapError((cause) =>
                  runtimeQueryError(
                    "loadSessionHistory",
                    request,
                    "runtime_unavailable",
                    cause.message,
                    cause,
                  ),
                ),
              ),
          ],
          { concurrency: 2 },
        ).pipe(
          Effect.map(([history, turns]) =>
            applySavedTurns(
              history,
              turns,
              runtime.descriptor.capabilities.history.exposesCompletionState,
            ),
          ),
          Effect.flatMap((history) => {
            if (!dependencies.projectHandoffHistory) return Effect.succeed(history);
            return dependencies
              .projectHandoffHistory(request, history)
              .pipe(
                Effect.mapError((cause) =>
                  runtimeQueryError(
                    "loadSessionHistory",
                    request,
                    "scope_mismatch",
                    "Cannot verify the runtime handoff context. Reload this session's history.",
                    cause,
                  ),
                ),
              );
          }),
        ),
      ),
    loadStagedHandoffHistory: (input) =>
      read(
        "loadSessionHistory",
        input,
        (queries, request) => queries.loadSessionHistory(request),
        (request) =>
          dependencies.isStagedHandoffMember?.(request)
            ? Effect.void
            : Effect.fail(
                runtimeQueryError(
                  "loadSessionHistory",
                  request,
                  "scope_mismatch",
                  "The staged handoff session is unavailable. Reopen the chat and check delivery again.",
                ),
              ),
      ),
    loadSessionTodos: (input) =>
      read("loadSessionTodos", input, (queries, request) => queries.loadSessionTodos(request)),
    loadSessionMcpServers: (input) =>
      read("loadSessionMcpServers", input, (queries, request) =>
        queries.loadSessionMcpServers(request),
      ),
    loadSessionDiff: (input) =>
      read("loadSessionDiff", input, (queries, request) => queries.loadSessionDiff(request)),
    loadFileStatus: (input) =>
      read("loadFileStatus", input, (queries, request) => queries.loadFileStatus(request)),
  };

  function requireAdapterBinding(
    input: RepoRuntimeRef,
    operation: string,
    resolvedProfileId: RuntimeProfileId,
  ): Effect.Effect<
    {
      runtime: RuntimeInstanceSummary;
      adapter: AgentSessionLiveAdapterPort;
    },
    RuntimeQueryError
  > {
    return Effect.gen(function* () {
      const runtime = yield* dependencies.runtimeRegistry
        .requireReady(resolvedProfileId)
        .pipe(
          Effect.mapError((cause) =>
            runtimeQueryError(operation, input, "runtime_unavailable", cause.message, cause),
          ),
        );
      const adapter = yield* dependencies.adapterRegistry
        .resolveForScope({ ...input, runtimeProfileId: resolvedProfileId })
        .pipe(
          Effect.mapError((cause) =>
            runtimeQueryError(
              operation,
              input,
              "runtime_unavailable",
              "The selected runtime has no active query adapter. Restart it from Diagnostics.",
              cause,
            ),
          ),
        );
      if (runtime.runtimeId !== adapter.binding.runtimeId || runtime.kind !== input.runtimeKind) {
        return yield* runtimeQueryError(
          operation,
          input,
          "runtime_unavailable",
          "The selected runtime changed or stopped. Reload the runtime data.",
        );
      }
      return { runtime, adapter };
    });
  }

  function resolveAdapter(
    input: RepoRuntimeRef & {
      runtimeProfileId?: RuntimeProfileId | undefined;
      externalSessionId?: string | undefined;
      workingDirectory?: string | undefined;
      sessionScope?: AgentSessionScope | undefined;
    },
    operation: string,
  ): Effect.Effect<
    {
      runtime: RuntimeInstanceSummary;
      adapter: AgentSessionLiveAdapterPort;
    },
    RuntimeQueryError
  > {
    return Effect.gen(function* () {
      const ownerProfileId = input.externalSessionId
        ? yield* resolveSessionOwnerProfileId(
            dependencies,
            { ...input, externalSessionId: input.externalSessionId },
            operation,
          )
        : undefined;
      if (
        ownerProfileId !== undefined &&
        input.runtimeProfileId !== undefined &&
        input.runtimeProfileId !== ownerProfileId
      ) {
        return yield* runtimeQueryError(
          operation,
          input,
          "scope_mismatch",
          "The selected session belongs to a different runtime profile. Select the matching session.",
        );
      }
      const resolvedProfileId =
        ownerProfileId ?? input.runtimeProfileId ?? defaultRuntimeProfileId(input.runtimeKind);
      return yield* requireAdapterBinding(input, operation, resolvedProfileId);
    });
  }
};

/** Saved workflow sessions stay readable after task cleanup removes their managed worktree. */
const readsSavedSession = (method: QueryMethod): boolean => method === "loadSessionHistory";

const supportsQuery = (runtime: RuntimeDescriptor, method: QueryMethod): boolean => {
  const { promptInput, optionalSurfaces, history } = runtime.capabilities;
  switch (method) {
    case "loadRuntimeCatalog":
      return true;
    case "searchFiles":
      return promptInput.supportsFileSearch;
    case "loadSessionHistory":
      return history.loadable;
    case "loadSessionTodos":
      return optionalSurfaces.supportsTodos;
    case "loadSessionMcpServers":
      return optionalSurfaces.supportsMcpStatus;
    case "loadSessionDiff":
      return optionalSurfaces.supportsDiff;
    case "loadFileStatus":
      return optionalSurfaces.supportsFileStatus;
  }
};
