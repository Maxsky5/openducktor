import {
  type AgentRuntimeCatalog,
  type AgentSessionLiveEnvelope,
  defaultRuntimeProfileId,
  isNoProjectWorkspace,
  resolveRuntimeProfileId,
  type RepoRuntimeRef,
  type RuntimeDescriptor,
  type RuntimeInstanceSummary,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import type { AgentRuntimeCatalogRead } from "@openducktor/core";
import { Effect } from "effect";
import { toCatalogResponse } from "../../runtimes/agent-runtime-catalog-response";
import {
  applyModelPreferences,
  type ReadModelPreferences,
} from "../../runtimes/runtime-model-selection";
import { checkoutConfigOf, joinRepoConfig } from "../../../config/server-settings";
import { requireCheckout } from "../../../domain/workspace-checkout";
import { hasNestedNodeErrorCode, HostValidationError } from "../../../effect/host-errors";
import type { AgentRuntimeQueryPort } from "../../../ports/agent-runtime-query-port";
import type { MachineCheckoutReadPort } from "../../../ports/checkout-read-port";
import type {
  RuntimeQueryAdapter,
  RuntimeQueryAdapterRegistry,
} from "../../../ports/runtime-query-adapter-port";
import { runtimeQueryError, type RuntimeQueryError } from "../../../ports/runtime-query-error";
import type {
  RuntimeQueryReadPort,
  RuntimeQuerySessionAccess,
} from "../../../ports/runtime-query-read-port";
import type { RuntimeRegistryPort } from "../../../ports/runtime-registry-port";
import type { MachineSessionFoldersPort } from "../../../ports/session-folders-port";
import type { WorkspaceCheckoutsPort } from "../../../ports/workspace-checkouts-port";
import type { WorktreeGates } from "../../tasks/worktrees/task-session-lifecycle-coordinator";
import {
  requireManagedHistoryDirectoryOf,
  type RuntimeHistoryWorkingDirectoryDependencies,
} from "../../runtimes/runtime-history-working-directory";
import { requireSessionScope, type QueryInput } from "../../runtimes/runtime-query-scope";

/** The parts of a runner that its runtime query reads use. */
export type RuntimeQueryReadDependencies = {
  readModelPreferences: ReadModelPreferences;
  /** Sends a live event of this runner to the clients. */
  publishLive: (envelope: AgentSessionLiveEnvelope) => void;
  checkouts: Pick<WorkspaceCheckoutsPort, "read">;
  checkoutReads: Pick<MachineCheckoutReadPort, "resolveRepository" | "requireRuntimeDirectory">;
  worktreeGates: Pick<WorktreeGates, "runWorktreeRead">;
  runtimeRegistry: Pick<RuntimeRegistryPort, "requireReady">;
  adapters: RuntimeQueryAdapterRegistry;
  sessionFolders: Pick<MachineSessionFoldersPort, "dataFolder">;
  /** The paths and file reads that find a removed managed worktree. */
  managedWorktrees: Pick<
    RuntimeHistoryWorkingDirectoryDependencies,
    "filesystem" | "worktreeBases" | "worktreeFiles"
  >;
};

type QueryMethod = keyof AgentRuntimeQueryPort;

/** The access of a read without a task: the session must only match the requested directory. */
const DIRECT: RuntimeQuerySessionAccess = { kind: "direct" };

/**
 * The runtime query reads of a runner over its own checkouts, worktree gates, and runtime adapters.
 * Each read holds the worktree read gate of its directory until it checked the runtime again, so a
 * worktree change waits for it, and a replaced runtime does not supply data for its replacement.
 * The session check runs before the read, with the server data of `access`.
 */
export const createRuntimeQueryReads = (
  dependencies: RuntimeQueryReadDependencies,
): RuntimeQueryReadPort => {
  /** The checkout of a read and its folder. No project has no checkout, only the data folder. */
  const readWorkspaceFolder = (method: QueryMethod, input: QueryInput) =>
    Effect.gen(function* () {
      if (isNoProjectWorkspace(input.workspaceId)) {
        const folder = yield* dependencies.sessionFolders
          .dataFolder()
          .pipe(
            Effect.mapError((cause) =>
              runtimeQueryError(method, input, "request_failed", cause.message, cause),
            ),
          );
        return { checkout: null, folder };
      }
      const record = yield* dependencies.checkouts
        .read(input.workspaceId)
        .pipe(
          Effect.mapError((cause) =>
            runtimeQueryError(
              method,
              input,
              "request_failed",
              "Could not read the checkout settings. Check the runner logs and reload the workspace.",
              cause,
            ),
          ),
        );
      const checkout = yield* requireCheckout(
        joinRepoConfig(
          { workspaceId: input.workspaceId },
          checkoutConfigOf(input.runnerId, record),
        ),
      ).pipe(
        Effect.mapError((cause) =>
          runtimeQueryError(method, input, "scope_mismatch", cause.message, cause),
        ),
      );
      const folder = yield* dependencies.checkoutReads
        .resolveRepository(checkout.repoPath)
        .pipe(
          Effect.mapError((cause) =>
            runtimeQueryError(
              method,
              input,
              "request_failed",
              "The checkout of the selected workspace is missing or inaccessible. Check the workspace folder.",
              cause,
            ),
          ),
        );
      return { checkout, folder };
    });

  const read = <Input extends QueryInput, Value>(
    method: QueryMethod,
    input: Input,
    access: RuntimeQuerySessionAccess,
    invoke: (
      queries: RuntimeQueryAdapter["queries"],
      runtime: RuntimeInstanceSummary,
      /** The requested directory, or the folder of the workspace. */
      directory: string,
    ) => Effect.Effect<Value, RuntimeQueryError>,
  ): Effect.Effect<Value, RuntimeQueryError> =>
    Effect.gen(function* () {
      const workspace = yield* readWorkspaceFolder(method, input);
      const directory = input.workingDirectory ?? workspace.folder;
      const directoryFailure = (cause: unknown) =>
        cause instanceof HostValidationError
          ? runtimeQueryError(method, input, "scope_mismatch", cause.message, cause)
          : runtimeQueryError(
              method,
              input,
              "request_failed",
              "Could not access the working directory. Check the folder and its permissions.",
              cause,
            );
      return yield* dependencies.worktreeGates.runWorktreeRead(
        directory,
        Effect.gen(function* () {
          // A No project read without a session uses the data folder, which is no session folder.
          const readsDataFolder = workspace.checkout === null && !input.workingDirectory;
          const requireDirectory = readsDataFolder
            ? Effect.void
            : dependencies.checkoutReads.requireRuntimeDirectory({
                workspaceId: input.workspaceId,
                checkout: workspace.checkout,
                workingDirectory: directory,
              });
          const readsRemovedWorktree = yield* requireDirectory.pipe(
            Effect.as(false),
            Effect.catchTag("HostOperationError", (cause) =>
              access.kind !== "staged_handoff" &&
              readsSavedSession(method) &&
              input.sessionScope?.kind === "workflow" &&
              hasNestedNodeErrorCode(cause, "ENOENT")
                ? Effect.succeed(true)
                : Effect.fail(cause),
            ),
            Effect.mapError(directoryFailure),
          );
          const { runtime, adapter } = yield* resolveAdapter(input, method);
          if (!supportsQuery(runtime.descriptor, method)) {
            return yield* runtimeQueryError(
              method,
              input,
              "unsupported_operation",
              `${runtime.descriptor.label} does not support this read.`,
            );
          }
          yield* requireSessionScope(adapter, access, input, method);
          if (readsRemovedWorktree) {
            yield* requireManagedHistoryDirectoryOf(
              dependencies.managedWorktrees,
              joinRepoConfig({ workspaceId: input.workspaceId }, workspace.checkout),
              {
                sessionScope: input.sessionScope,
                runnerId: input.runnerId,
                workspaceId: input.workspaceId,
                workingDirectory: directory,
              },
            ).pipe(Effect.mapError(directoryFailure));
          }
          const value = yield* invoke(adapter.queries, runtime, directory);
          const current = yield* requireAdapterBinding(
            input,
            method,
            adapter.binding.runtimeProfileId,
          );
          if (current.adapter.binding.runtimeId !== adapter.binding.runtimeId) {
            return yield* runtimeQueryError(
              method,
              input,
              "runtime_unavailable",
              "The runtime changed during this read. Reload the runtime data.",
            );
          }
          return value;
        }),
      );
    });

  return {
    loadRuntimeCatalog: (input) =>
      read("loadRuntimeCatalog", input, DIRECT, (queries, runtime, workingDirectory) =>
        Effect.gen(function* () {
          const applyPreferences = (native: AgentRuntimeCatalog) =>
            applyModelPreferences(
              dependencies.readModelPreferences,
              "loadRuntimeCatalog",
              input,
              native,
            );
          const runFork = Effect.runForkWith(yield* Effect.context<never>());
          const onPartialCatalog = (partial: AgentRuntimeCatalogRead) => {
            runFork(
              applyPreferences(toCatalogResponse(partial, runtime)).pipe(
                Effect.map((catalog) =>
                  dependencies.publishLive({
                    type: "runtime_catalog_partial",
                    scope: {
                      runnerId: input.runnerId,
                      workspaceId: input.workspaceId,
                      runtimeKind: input.runtimeKind,
                      runtimeProfileId: resolveRuntimeProfileId(
                        input.runtimeKind,
                        input.runtimeProfileId,
                      ),
                      workingDirectory: input.workingDirectory,
                    },
                    catalog,
                  }),
                ),
                // The complete read applies the same preferences and reports their failure.
                Effect.ignore,
              ),
            );
          };
          const target = { ...input, workingDirectory };
          const native = yield* queries.loadRuntimeCatalog(
            // Only a Claude read starts MCP servers and can answer before they connect.
            input.runtimeKind === "claude" && !input.forSubagent
              ? { ...target, onPartialCatalog }
              : target,
            runtime.descriptor.label,
          );
          return yield* applyPreferences(native);
        }),
      ),
    searchFiles: (input) =>
      read("searchFiles", input, DIRECT, (queries) => queries.searchFiles(input)),
    loadSessionHistory: (input, access, messageId) =>
      read("loadSessionHistory", input, access, (queries, runtime) =>
        queries
          .loadSessionHistory(input, { withDeniedToolParts: access.kind !== "staged_handoff" })
          .pipe(
            Effect.map((history) => ({
              history: messageId
                ? history.filter((message) => message.messageId === messageId)
                : history,
              exposesCompletionState:
                runtime.descriptor.capabilities.history.exposesCompletionState,
            })),
          ),
      ),
    loadSessionTodos: (input, access) =>
      read("loadSessionTodos", input, access, (queries) => queries.loadSessionTodos(input)),
    loadSessionMcpServers: (input) =>
      read("loadSessionMcpServers", input, DIRECT, (queries) =>
        queries.loadSessionMcpServers(input),
      ),
  };

  /** The ready runtime of a profile and its adapter. It fails when they do not match. */
  function requireAdapterBinding(
    input: RepoRuntimeRef,
    operation: string,
    resolvedProfileId: RuntimeProfileId,
  ): Effect.Effect<
    { runtime: RuntimeInstanceSummary; adapter: RuntimeQueryAdapter },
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
      const adapter = yield* dependencies.adapters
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

  /**
   * The runtime and adapter of a read: the profile that owns its session, else the requested
   * profile, else the default profile of the runtime kind.
   */
  function resolveAdapter(
    input: QueryInput & { runtimeProfileId?: RuntimeProfileId | undefined },
    operation: string,
  ) {
    return Effect.gen(function* () {
      const { runnerId, workspaceId, runtimeKind, externalSessionId, workingDirectory } = input;
      const ownerProfileId = externalSessionId
        ? yield* dependencies.adapters
            .findOwnerProfileId({
              runnerId,
              workspaceId,
              runtimeKind,
              externalSessionId,
              workingDirectory,
            })
            .pipe(
              Effect.map((profileId) => profileId ?? undefined),
              Effect.mapError((cause) =>
                runtimeQueryError(operation, input, "runtime_unavailable", cause.message, cause),
              ),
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
  }
};
