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
  "settings.catalogSnapshotRead": () => settingsConfig.readWorkspaceCatalogSnapshot(),
  "settings.configRead": ({ workspaceIds }) => settingsConfig.readConfig(workspaceIds),
  "settings.agentRuntimesRead": () => agentRuntimesReaderOf(settingsConfig).readAgentRuntimes(),
  "tasks.worktreeOwnershipRead": (input) =>
    stores.taskOwnership.listTaskDirectoriesForWorktreeOwnership(input),
  "tasks.ownerCheck": (input) => stores.taskStore.getTask(input).pipe(Effect.asVoid),
  "workspaceSessions.get": (input) => stores.workspaceSessionStore.get(input),
  "workspaceSessions.worktreeOwnershipRead": (input) =>
    stores.workspaceSessionStore.listForWorktreeOwnership(input),
});
