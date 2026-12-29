import type {
  GitTargetBranch,
  TaskCard,
  TaskAssetDescriptionMutation,
  TaskCreateInput,
  TaskUpdatePatch,
} from "@openducktor/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { removeAgentSessionListQueries } from "../../queries/agent-sessions";
import { invalidateRepoIssueItemsQueries } from "../../queries/issue-items";
import { runClosingTaskMutation, type TaskChatDraftCleanup } from "./task-chat-draft-cleanup";
import type { TaskMutationRunner } from "./task-mutation-runner";
import { requireWorkspaceRef, toUpdateSuccessDescription } from "./task-operations-model";
import { useHostClient } from "../../connection/client-connection-react";
import type { BackgroundOperationInvocation, HostClient } from "@openducktor/host-client";
import type { CloseTaskOptions } from "../../types/task-close";
import type {
  TaskCreateWorkspace,
  TaskMutationCommands,
  TaskSaveFailureAction,
} from "../../types/state-slices";

type UseTaskMutationCommandsArgs = {
  activeWorkspaceId: string | null;
  runTaskMutation: TaskMutationRunner["runTaskMutation"];
  taskChatDraftCleanup: Pick<TaskChatDraftCleanup, "runMutation">;
};

export type TaskMutationCommandHostPort = Pick<
  HostClient,
  "taskCreate" | "taskUpdate" | "taskDelete" | "taskClose" | "taskWorktreeRemove"
>;

type CreateTaskMutationCommandsArgs = {
  activeWorkspaceId: string | null;
  runTaskMutation: TaskMutationRunner["runTaskMutation"];
  hostPort: TaskMutationCommandHostPort;
  queryClient: QueryClient;
  taskChatDraftCleanup: Pick<TaskChatDraftCleanup, "runMutation">;
};

export const createTaskMutationCommands = ({
  activeWorkspaceId,
  runTaskMutation,
  hostPort,
  queryClient,
  taskChatDraftCleanup,
}: CreateTaskMutationCommandsArgs): TaskMutationCommands => {
  const createTask = async (
    { workspaceId, workspaceName }: TaskCreateWorkspace,
    input: TaskCreateInput,
    assets?: TaskAssetDescriptionMutation,
    failureAction?: TaskSaveFailureAction,
  ): Promise<void> => {
    const title = input.title.trim();
    if (!title) return;

    await runTaskMutation({
      run: async () => {
        await hostPort.taskCreate({ workspaceId }, { ...input, title }, assets);
      },
      successTitle: "Task created",
      // A task in another workspace does not show on the board, so the message names its workspace.
      successDescription:
        workspaceId === activeWorkspaceId ? title : `${title} is in ${workspaceName}.`,
      failureTitle: "Could not create task",
      failureAction,
    });
  };

  const updateTask = async (
    taskId: string,
    patch: TaskUpdatePatch,
    assets?: TaskAssetDescriptionMutation,
    failureAction?: TaskSaveFailureAction,
  ): Promise<void> => {
    await runTaskMutation({
      run: async (workspace) => {
        await hostPort.taskUpdate(workspace, taskId, patch, assets);
      },
      successTitle: "Task updated",
      successDescription: toUpdateSuccessDescription(taskId, patch),
      failureTitle: "Could not update task",
      failureAction,
    });
  };

  const setTaskTargetBranch = async (
    taskId: string,
    targetBranch: GitTargetBranch,
  ): Promise<void> => {
    await runTaskMutation({
      run: async (workspace) => {
        await hostPort.taskUpdate(workspace, taskId, { targetBranch });
      },
      successDescription: taskId,
      failureTitle: "Could not change target branch",
    });
  };

  const deleteTask = async (taskId: string): Promise<void> => {
    const workspace = requireWorkspaceRef(activeWorkspaceId);
    await runTaskMutation({
      background: {
        workspace,
        taskId,
        action: "Delete task",
      },
      run: async (tracking: BackgroundOperationInvocation) => {
        await runClosingTaskMutation({
          cleanup: taskChatDraftCleanup,
          queryClient,
          workspaceId: workspace.workspaceId,
          taskIds: [taskId],
          mutation: () => hostPort.taskDelete(workspace, taskId, tracking),
        });
      },
    });
    await Promise.all([
      invalidateRepoIssueItemsQueries(queryClient, workspace),
      removeAgentSessionListQueries(queryClient, workspace, [taskId]),
    ]);
  };

  const closeTask = async (
    taskId: string,
    { removeWorktree }: CloseTaskOptions,
  ): Promise<TaskCard> => {
    const workspace = requireWorkspaceRef(activeWorkspaceId);
    return runTaskMutation({
      background: {
        workspace,
        taskId,
        action: "Close task",
      },
      run: (tracking: BackgroundOperationInvocation) =>
        runClosingTaskMutation({
          cleanup: taskChatDraftCleanup,
          queryClient,
          workspaceId: workspace.workspaceId,
          taskIds: [taskId],
          mutation: () => hostPort.taskClose(workspace, taskId, removeWorktree, tracking),
        }),
    });
  };

  const removeTaskWorktree = async (taskId: string): Promise<void> => {
    const workspace = requireWorkspaceRef(activeWorkspaceId);
    await runTaskMutation({
      background: {
        workspace,
        taskId,
        action: "Remove worktree",
      },
      run: (tracking: BackgroundOperationInvocation) =>
        hostPort.taskWorktreeRemove(workspace, taskId, tracking),
    });
  };

  return {
    createTask,
    updateTask,
    setTaskTargetBranch,
    deleteTask,
    closeTask,
    removeTaskWorktree,
  };
};

export function useTaskMutationCommands({
  activeWorkspaceId,
  runTaskMutation,
  taskChatDraftCleanup,
}: UseTaskMutationCommandsArgs): TaskMutationCommands {
  const queryClient = useQueryClient();
  const host = useHostClient();
  return useMemo(
    () =>
      createTaskMutationCommands({
        activeWorkspaceId,
        runTaskMutation,
        hostPort: host,
        queryClient,
        taskChatDraftCleanup,
      }),
    [activeWorkspaceId, host, runTaskMutation, taskChatDraftCleanup, queryClient],
  );
}
