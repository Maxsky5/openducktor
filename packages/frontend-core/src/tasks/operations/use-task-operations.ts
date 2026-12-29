import { useMemo } from "react";
import { createProductionTaskChatDraftCleanup } from "./task-chat-draft-cleanup";
import { useTaskMutationRunner } from "./task-mutation-runner";
import type { UseTaskOperationsArgs, UseTaskOperationsResult } from "./task-operations-types";
import { useTaskMutationCommands } from "./use-task-mutation-commands";
import { useTaskPullRequestOperations } from "./use-task-pull-request-operations";
import { useTaskReadFlow } from "./use-task-read-flow";
import { useTaskResetOperations } from "./use-task-reset-operations";
import { useClientConnection } from "../../connection/client-connection-react";

export function useTaskOperations({
  activeWorkspace,
}: UseTaskOperationsArgs): UseTaskOperationsResult {
  const { feedback, host: hostConnection } = useClientConnection();
  const host = hostConnection.client;
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;
  const taskChatDraftCleanup = useMemo(
    () => createProductionTaskChatDraftCleanup(host, feedback),
    [host, feedback],
  );
  const taskReadFlow = useTaskReadFlow({ activeWorkspaceId });
  const mutationRunner = useTaskMutationRunner({ activeWorkspaceId });
  const mutationCommands = useTaskMutationCommands({
    activeWorkspaceId,
    runTaskMutation: mutationRunner.runTaskMutation,
    taskChatDraftCleanup,
  });
  const resetOperations = useTaskResetOperations({
    activeWorkspaceId,
    refreshTaskData: taskReadFlow.refreshTaskData,
  });
  const pullRequestOperations = useTaskPullRequestOperations({
    activeWorkspaceId,
    tasks: taskReadFlow.tasks,
    refreshTaskData: taskReadFlow.refreshTaskData,
    runTaskMutation: mutationRunner.runTaskMutation,
    pullRequestHostPort: host,
    feedback,
    taskChatDraftCleanup,
  });

  return {
    ...pullRequestOperations,
    ...taskReadFlow,
    ...mutationCommands,
    ...resetOperations,
  };
}
