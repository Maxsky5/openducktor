import { runnerFailure } from "../../../application/runners/runner-failure";
import type { ModelSettingsService } from "../../../application/models/model-settings-service";
import type { HostError } from "../../../effect/host-errors";
import type { SERVER_READ_REQUESTS } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { workspaceNotConfigured } from "../../../application/workspaces/shared-repo-settings-reads";
import type { OperationHandlers } from "../runner-link-operations";
import { agentRuntimesReaderOf } from "../../../ports/agent-runtimes-reader-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { TaskOwnershipReader, TaskReader } from "../../../ports/task-repository-ports";
import type { WorkspaceSessionStorePort } from "../../../ports/workspace-session-store-port";

/** The server requests that read server data for the services of a runner. */
export type ServerReadRequestHandlers = OperationHandlers<typeof SERVER_READ_REQUESTS>;

/**
 * Serves the server reads of the runner services with the server settings and stores, so each read
 * keeps its typed errors.
 */
export const createServerReadRequests = (
  settingsConfig: Pick<
    SettingsConfigPort,
    "readWorkspaceCatalogSnapshot" | "readConfig" | "readGlobalConfig" | "readRepoConfig"
  >,
  stores: {
    taskStore: Pick<TaskReader, "getTask">;
    taskOwnership: Pick<TaskOwnershipReader, "listTaskDirectoriesForWorktreeOwnership">;
    workspaceSessionStore: Pick<WorkspaceSessionStorePort, "get" | "listForWorktreeOwnership">;
  },
  modelSettings: Pick<ModelSettingsService, "readDisabledModels">,
  runnerId: string,
  workspaces: () => Effect.Effect<Set<string>, HostError>,
): ServerReadRequestHandlers => ({
  // The settings reads send only server values. The runner adds its checkouts and runtime values,
  // so no read here calls the runner back.
  "settings.repoConfigRead": ({ workspaceId }) =>
    settingsConfig
      .readRepoConfig(workspaceId)
      .pipe(
        Effect.flatMap((repo) =>
          repo ? Effect.succeed(repo) : Effect.fail(workspaceNotConfigured(workspaceId)),
        ),
      ),
  "settings.catalogSnapshotRead": () =>
    Effect.gen(function* () {
      const allowed = yield* workspaces();
      const snapshot = yield* settingsConfig.readWorkspaceCatalogSnapshot();
      return {
        ...snapshot,
        activeWorkspace:
          snapshot.activeWorkspace && allowed.has(snapshot.activeWorkspace)
            ? snapshot.activeWorkspace
            : undefined,
        workspaceOrder: snapshot.workspaceOrder.filter((id) => allowed.has(id)),
        workspaces: snapshot.workspaces.filter((row) => allowed.has(row.workspaceId)),
      };
    }),
  "settings.configRead": ({ workspaceIds }) =>
    Effect.gen(function* () {
      const allowed = yield* workspaces();
      const config = yield* settingsConfig.readConfig(workspaceIds ?? [...allowed]);
      return {
        ...config,
        activeWorkspace:
          config.activeWorkspace && allowed.has(config.activeWorkspace)
            ? config.activeWorkspace
            : undefined,
        workspaceOrder: config.workspaceOrder.filter((id) => allowed.has(id)),
        recentWorkspaces: config.recentWorkspaces.filter((id) => allowed.has(id)),
      };
    }),
  "settings.agentRuntimesRead": () => agentRuntimesReaderOf(settingsConfig).readAgentRuntimes(),
  "settings.disabledModelsRead": ({ runtimeKind }) =>
    modelSettings.readDisabledModels(runnerId, runtimeKind),
  "tasks.worktreeOwnershipRead": (input) =>
    stores.taskOwnership.listTaskDirectoriesForWorktreeOwnership({ ...input, runnerId }),
  "tasks.ownerCheck": (input) =>
    stores.taskStore.getTask(input).pipe(
      Effect.flatMap((task) => {
        const placement = task.runnerId ?? task.pendingRunnerId;
        return placement && placement !== runnerId
          ? Effect.fail(runnerFailure(runnerId, "runner_mismatch"))
          : Effect.void;
      }),
    ),
  "workspaceSessions.get": (input) =>
    stores.workspaceSessionStore
      .get(input)
      .pipe(
        Effect.flatMap((session) =>
          session.runnerId === runnerId
            ? Effect.succeed(session)
            : Effect.fail(runnerFailure(runnerId, "runner_mismatch")),
        ),
      ),
  "workspaceSessions.worktreeOwnershipRead": (input) =>
    stores.workspaceSessionStore.listForWorktreeOwnership({ ...input, runnerId }),
});
