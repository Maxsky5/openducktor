import type { WorkspaceRecord, WorkspaceRef } from "@openducktor/contracts";
import { workspaceScopeKey } from "../queries/workspace-scope";
import type { QueryClient } from "@tanstack/react-query";
import type { HostConnection } from "../connection/host-connection";
import { createAgentSessionViewSync } from "../queries/agent-session-view-sync";
import { getProductionTaskViewSync } from "../queries/task-view-sync";
import type { AgentSessionsStore } from "../sessions/agent-sessions-store";
import { createTaskStreamController, type TaskStreamController } from "./task-stream-controller";
import { HostInvokeError } from "@openducktor/host-client";

export type HostTaskStreamInput = {
  queryClient: QueryClient;
  getOpenWorkspaces: () => readonly WorkspaceRef[];
  getActiveWorkspace: () => WorkspaceRef | null;
  /** The record of an open workspace, or null when the workspace is not open. */
  getWorkspace: (
    workspaceId: string,
  ) => Pick<WorkspaceRecord, "workspaceId" | "workspaceName" | "checkouts"> | null;
  onDegraded: (cause: unknown) => void;
  onSnapshotFinished?: (workspace: WorkspaceRef, succeeded: boolean) => void;
  onSnapshotStarted?: (workspace: WorkspaceRef) => void;
  onWorkspaceFailures: (failures: ReadonlyMap<WorkspaceRef, unknown>) => void;
};

/**
 * The task stream of a host connection. It keeps the cached task lists, documents, and session
 * lists of the open workspaces current with the task events of the host.
 */
export const createHostTaskStreamController = (
  host: HostConnection,
  sessionStore: Pick<AgentSessionsStore, "listSessionTaskIds" | "removeTaskSessions">,
  {
    queryClient,
    getOpenWorkspaces,
    getActiveWorkspace,
    getWorkspace,
    ...callbacks
  }: HostTaskStreamInput,
): TaskStreamController =>
  createTaskStreamController({
    transport: host,
    taskViewSync: getProductionTaskViewSync(queryClient),
    agentSessionViewSync: createAgentSessionViewSync({
      queryClient,
      readPort: host.client,
      listSessionTaskIds: (scope) => sessionStore.listSessionTaskIds(scope),
      removeTaskSessions: (scope, taskIds) => sessionStore.removeTaskSessions(scope, taskIds),
      refreshLiveSessions: async ({ workspaceId }) => {
        const workspace = getWorkspace(workspaceId);
        if (workspace === null) throw new Error(`Workspace "${workspaceId}" is no longer open.`);
        await Promise.all(
          workspace.checkouts.map(async ({ runnerId, checkout }) => {
            if (!checkout) return;
            try {
              await host.client.agentSessionLiveRefresh({ runnerId, workspaceId });
            } catch (cause) {
              if (
                cause instanceof HostInvokeError &&
                cause.failure?.kind === "runner" &&
                ["runner_offline", "runner_recovering", "runner_revoked"].includes(
                  cause.failure.runnerFailure.kind,
                )
              )
                return;
              throw cause;
            }
          }),
        );
      },
      isWorkspaceOpen: (workspace) =>
        getOpenWorkspaces().some(
          (scope) => workspaceScopeKey(scope) === workspaceScopeKey(workspace),
        ),
      isWorkspaceActive: (workspace) => getActiveWorkspace()?.workspaceId === workspace.workspaceId,
    }),
    getOpenWorkspaces,
    ...callbacks,
  });
