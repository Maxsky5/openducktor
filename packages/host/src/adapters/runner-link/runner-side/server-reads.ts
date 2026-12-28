import { Effect } from "effect";
import { buildWorkspaceCatalog } from "../../../application/workspaces/workspace-catalog-model";
import { reportedCheckouts } from "../../../application/runner-steps/worktrees/worktree-locations";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-model";
import {
  checkoutConfigOf,
  joinCatalogSnapshot,
  joinRepoConfig,
  joinServerConfig,
} from "../../../config/server-settings";
import { errorMessage, HostValidationError } from "../../../effect/host-errors";
import type { AgentRuntimesReaderPort } from "../../../ports/agent-runtimes-reader-port";
import type { RunnerSettingsPort } from "../../../ports/runner-settings-port";
import type { ServerRequestPort } from "../../../ports/server-request-port";
import type { WorktreeBasesPort } from "../../../ports/worktree-bases-port";
import {
  SETTINGS_CONFIG_ERRORS,
  type CheckoutSettingsReads,
  type ServerCatalogSnapshot,
} from "../../../ports/settings-config-port";
import type { RunnerWorkspaceCheckoutsPort } from "../../../ports/workspace-checkouts-port";
import {
  TASK_STORE_ERRORS,
  type TaskOwnershipReader,
  type TaskReader,
  type TaskStoreError,
} from "../../../ports/task-repository-ports";
import type { WorkspaceSessionStorePort } from "../../../ports/workspace-session-store-port";
import { serverCaller } from "../link-caller";

// The server data that the services of a runner read. Each read is one server request, so the
// services keep the port types that they use in one process.

/** The workspace IDs of a cross-workspace read. A caller can pass workspaces with more fields. */
const workspaceRefsOf = (input: { workspaces: readonly { workspaceId: string }[] }) =>
  input.workspaces.map(({ workspaceId }) => ({ workspaceId }));

/** The checkouts of the runner store and the path rules of this runner, for its settings reads. */
export type RunnerLocalCheckouts = {
  readonly store: {
    readonly checkouts: Pick<RunnerWorkspaceCheckoutsPort, "runnerId" | "read" | "list">;
  };
  readonly worktreeBases: Pick<WorktreeBasesPort, "managedBase">;
};

/**
 * The catalog snapshot of the server with the checkouts of the runner store and the worktree bases
 * that this runner resolves for them.
 */
const runnerCatalogSnapshot = (
  worktreeBases: RunnerLocalCheckouts["worktreeBases"],
  snapshot: ServerCatalogSnapshot,
  runnerId: string,
  checkouts: Parameters<typeof reportedCheckouts>[1],
) => joinCatalogSnapshot(snapshot, runnerId, reportedCheckouts(worktreeBases, checkouts));

/** The checkouts and the runtime machine settings of the runner store, for its settings reads. */
export type RunnerLocalValues = {
  readonly store: { readonly runnerSettings: Pick<RunnerSettingsPort, "readValues"> };
};

/**
 * The saved workspace settings and the workspace catalog. The server sends its values, and the
 * runner adds the checkouts of its own store, so a read never calls the runner back.
 */
export const createServerWorkspaceSettingsReads = (
  server: ServerRequestPort,
  { store, worktreeBases }: RunnerLocalCheckouts,
): Pick<WorkspaceSettingsService, "getLocalRepoConfig" | "getWorkspaceCatalog"> => {
  const call = serverCaller(server, SETTINGS_CONFIG_ERRORS);
  return {
    getLocalRepoConfig: (workspace) => {
      const workspaceId = workspace instanceof Object ? workspace.workspaceId : workspace;
      return Effect.all(
        [
          call("settings.repoConfigRead", { workspaceId }),
          store.checkouts.read(workspaceId),
          store.checkouts.runnerId(),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Effect.map(([repo, checkout, runnerId]) =>
          joinRepoConfig(repo, checkoutConfigOf(runnerId, checkout)),
        ),
      );
    },
    getWorkspaceCatalog: () =>
      Effect.all(
        [
          call("settings.catalogSnapshotRead", {}),
          store.checkouts.list(),
          store.checkouts.runnerId(),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Effect.flatMap(([snapshot, checkouts, runnerId]) =>
          Effect.try({
            try: () =>
              buildWorkspaceCatalog(
                runnerCatalogSnapshot(
                  worktreeBases,
                  snapshot,
                  runnerId,
                  checkouts.map((checkout) => [checkout.workspaceId, checkout]),
                ),
              ),
            catch: (cause) => new HostValidationError({ message: errorMessage(cause), cause }),
          }),
        ),
      ),
  };
};

/**
 * The settings reads of the runner. The server sends its values, and the runner adds the checkouts
 * and the runtime machine settings of its own store. The runner never writes server settings.
 */
export const createServerSettingsConfigReads = (
  server: ServerRequestPort,
  { store, worktreeBases }: RunnerLocalValues & Pick<RunnerLocalCheckouts, "worktreeBases">,
): CheckoutSettingsReads => {
  const call = serverCaller(server, SETTINGS_CONFIG_ERRORS);
  return {
    // The runner passes no saved preferences, so the server reads them.
    readWorkspaceCatalogSnapshot: () =>
      Effect.all([call("settings.catalogSnapshotRead", {}), store.runnerSettings.readValues()], {
        concurrency: "unbounded",
      }).pipe(
        Effect.map(([snapshot, runner]) =>
          runnerCatalogSnapshot(worktreeBases, snapshot, runner.runnerId, runner.checkouts),
        ),
      ),
    readConfig: (workspaceIds) =>
      Effect.all(
        [
          call("settings.configRead", workspaceIds === undefined ? {} : { workspaceIds }),
          store.runnerSettings.readValues(),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Effect.map(([config, runner]) =>
          joinServerConfig(
            {
              ...config,
              agentModelFavorites: config.agentModelFavorites.map((favorite) => ({
                ...favorite,
                runnerId: favorite.runnerId ?? runner.runnerId,
              })),
            },
            runner,
          ),
        ),
      ),
  };
};

/** The saved settings of a workspace. The read fails for a workspace that the server does not save. */
export const createServerRepoConfigReads = (server: ServerRequestPort) => ({
  readRepoConfig: (workspaceId: string) =>
    serverCaller(server, SETTINGS_CONFIG_ERRORS)("settings.repoConfigRead", { workspaceId }),
});

/**
 * The saved settings of a workspace with the saved values of its shared settings, or null for a
 * workspace that the server does not save.
 */
export const createServerSavedRepoConfigReads = (server: ServerRequestPort) => ({
  readRepoConfig: (workspaceId: string) =>
    serverCaller(server, SETTINGS_CONFIG_ERRORS)("settings.configRead", {
      workspaceIds: [workspaceId],
    }).pipe(Effect.map((config) => config.workspaces[workspaceId] ?? null)),
});

/** The saved policies of the agent runtimes. */
export const createServerAgentRuntimesReader = (
  server: ServerRequestPort,
): AgentRuntimesReaderPort => ({
  readAgentRuntimes: () =>
    serverCaller(server, SETTINGS_CONFIG_ERRORS)("settings.agentRuntimesRead", {}),
});

/** The task reads of the runner services. */
export const createServerTaskReads = (
  server: ServerRequestPort,
): Pick<TaskOwnershipReader, "listTaskDirectoriesForWorktreeOwnership"> & {
  /** Fails with the task store error of the server when the workspace has no such task. */
  requireTask(input: Parameters<TaskReader["getTask"]>[0]): Effect.Effect<void, TaskStoreError>;
} => ({
  listTaskDirectoriesForWorktreeOwnership: (input) =>
    serverCaller(server, TASK_STORE_ERRORS)("tasks.worktreeOwnershipRead", {
      workspaces: workspaceRefsOf(input),
    }),
  requireTask: (input) =>
    serverCaller(server, TASK_STORE_ERRORS)("tasks.ownerCheck", {
      workspaceId: input.workspaceId,
      taskId: input.taskId,
    }).pipe(Effect.asVoid),
});

/** The saved Workspace Session reads of the runner services. */
export const createServerWorkspaceSessionReads = (
  server: ServerRequestPort,
): Pick<WorkspaceSessionStorePort, "get" | "listForWorktreeOwnership"> => ({
  get: (input) =>
    serverCaller(server, TASK_STORE_ERRORS)("workspaceSessions.get", {
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
    }),
  listForWorktreeOwnership: (input) =>
    serverCaller(server, TASK_STORE_ERRORS)("workspaceSessions.worktreeOwnershipRead", {
      workspaces: workspaceRefsOf(input),
    }),
});

/** Reads whether a runtime profile commit is still the latest commit of the server. */
export const createServerUsageCommitReads = (server: ServerRequestPort) => ({
  isLatestCommit: (commitSeq: number) =>
    serverCaller(server, [])("usage.profileCommitSeqRead", {}).pipe(
      Effect.map((latest) => latest.commitSeq === commitSeq),
    ),
});
