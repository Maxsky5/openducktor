import type { WorkspaceRecord, WorkspaceRef } from "@openducktor/contracts";
import { workspaceScopeKey } from "../queries/workspace-scope";
import type { QueryClient } from "@tanstack/react-query";
import type { HostConnection } from "../connection/host-connection";
import { createAgentSessionViewSync } from "../queries/agent-session-view-sync";
import { getProductionTaskViewSync } from "../queries/task-view-sync";
import type { AgentSessionsStore } from "../sessions/agent-sessions-store";
import { createTaskStreamController, type TaskStreamController } from "./task-stream-controller";
import { requireWorkspaceCheckoutRef } from "../workspaces/workspace-runner";

export type HostTaskStreamInput = {
  queryClient: QueryClient;
  getOpenWorkspaces: () => readonly WorkspaceRef[];
  getActiveWorkspace: () => WorkspaceRef | null;
  /** The record of an open workspace, or null when the workspace is not open. */
  getWorkspace: (
    workspaceId: string,
  ) => Pick<WorkspaceRecord, "workspaceId" | "workspaceName" | "checkout"> | null;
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
      refreshLiveSessions: ({ workspaceId }) => {
        const workspace = getWorkspace(workspaceId);
        if (workspace === null) throw new Error(`Workspace "${workspaceId}" is no longer open.`);
        const { runnerId } = requireWorkspaceCheckoutRef(workspace);
        return host.client.agentSessionLiveRefresh({ runnerId, workspaceId });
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
