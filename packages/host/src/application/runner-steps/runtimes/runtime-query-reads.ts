import {
  defaultRuntimeProfileId,
  type RepoRuntimeRef,
  type RuntimeDescriptor,
  type RuntimeInstanceSummary,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  applyModelPreferences,
  type ReadModelPreferences,
} from "../../runtimes/runtime-model-selection";
import { checkoutConfigOf } from "../../../config/server-settings";
import { requireCheckout } from "../../../domain/workspace-checkout";
import { hasNestedNodeErrorCode } from "../../../effect/host-errors";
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
  checkouts: Pick<WorkspaceCheckoutsPort, "read">;
  checkoutReads: Pick<MachineCheckoutReadPort, "resolveRepository" | "requireRuntimeDirectory">;
  worktreeGates: Pick<WorktreeGates, "runWorktreeRead">;
  /** Fails at once while the runtime starts, because a read asks it inside the worktree gate. */
  runtimeRegistry: Pick<RuntimeRegistryPort, "requireReady">;
  waitForRuntimeStart: (runtimeProfileId: RuntimeProfileId) => Effect.Effect<void>;
  adapters: RuntimeQueryAdapterRegistry;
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
 * The session check runs before the read, with the server data of `access`. The wait for a first
 * runtime start comes before the gate, so it does not hold up a worktree change.
 */
export const createRuntimeQueryReads = (
  dependencies: RuntimeQueryReadDependencies,
): RuntimeQueryReadPort => {
  const read = <Input extends QueryInput, Value>(
    method: QueryMethod,
    input: Input,
    access: RuntimeQuerySessionAccess,
    invoke: (
      queries: RuntimeQueryAdapter["queries"],
      runtime: RuntimeInstanceSummary,
    ) => Effect.Effect<Value, RuntimeQueryError>,
  ): Effect.Effect<Value, RuntimeQueryError> =>
    Effect.gen(function* () {
      const { checkout, repoPath } = yield* dependencies.checkouts.read(input.workspaceId).pipe(
        Effect.flatMap((record) =>
          requireCheckout({
            workspaceId: input.workspaceId,
            checkout: checkoutConfigOf(input.runnerId, record),
          }),
        ),
        Effect.flatMap((checkout) =>
          dependencies.checkoutReads
            .resolveRepository(checkout.repoPath)
            .pipe(Effect.map((repoPath) => ({ checkout, repoPath }))),
        ),
        Effect.mapError((cause) =>
          runtimeQueryError(
            method,
            input,
            "scope_mismatch",
            "The checkout of the selected workspace is missing or inaccessible. Check the workspace folder.",
            cause,
          ),
        ),
      );
      const directory = input.workingDirectory ?? repoPath;
      const directoryFailure = (cause: unknown) =>
        runtimeQueryError(
          method,
          input,
          "scope_mismatch",
          "The working directory is missing, inaccessible, or outside the selected workspace. Select an existing workspace directory.",
          cause,
        );
      // A wrong directory fails before a wrong profile, so the gate reports the failed profile.
      const profile = yield* Effect.result(resolveProfileId(input, method));
      if (profile._tag === "Success") yield* dependencies.waitForRuntimeStart(profile.success);
      return yield* dependencies.worktreeGates.runWorktreeRead(
        directory,
        Effect.gen(function* () {
          const readsRemovedWorktree = yield* dependencies.checkoutReads
            .requireRuntimeDirectory({
              workspaceId: input.workspaceId,
              checkout,
              workingDirectory: directory,
            })
            .pipe(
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
          const { runtime, adapter } = yield* requireAdapterBinding(
            input,
            method,
            yield* Effect.fromResult(profile),
          );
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
              { workspaceId: input.workspaceId, checkout },
              {
                sessionScope: input.sessionScope,
                runnerId: input.runnerId,
                workspaceId: input.workspaceId,
                workingDirectory: directory,
              },
            ).pipe(Effect.mapError(directoryFailure));
          }
          const value = yield* invoke(adapter.queries, runtime);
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
      read("loadRuntimeCatalog", input, DIRECT, (queries, runtime) =>
        queries
          .loadRuntimeCatalog(input, runtime.descriptor.label)
          .pipe(
            Effect.flatMap((native) =>
              applyModelPreferences(
                dependencies.readModelPreferences,
                "loadRuntimeCatalog",
                input,
                native,
              ),
            ),
          ),
      ),
    searchFiles: (input) =>
      read("searchFiles", input, DIRECT, (queries) => queries.searchFiles(input)),
    loadSessionHistory: (input, access) =>
      read("loadSessionHistory", input, access, (queries, runtime) =>
        queries
          .loadSessionHistory(input, { withDeniedToolParts: access.kind !== "staged_handoff" })
          .pipe(
            Effect.map((history) => ({
              history,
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
    loadSessionDiff: (input) =>
      read("loadSessionDiff", input, DIRECT, (queries) => queries.loadSessionDiff(input)),
    loadFileStatus: (input) =>
      read("loadFileStatus", input, DIRECT, (queries) => queries.loadFileStatus(input)),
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
   * The runtime profile of a read: the profile that owns its session, else the requested profile,
   * else the default profile of the runtime kind.
   */
  function resolveProfileId(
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
      return ownerProfileId ?? input.runtimeProfileId ?? defaultRuntimeProfileId(input.runtimeKind);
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
