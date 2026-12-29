import type { ResolvedTaskCard } from "@openducktor/workflows";
import { type ComponentProps, useCallback, useMemo } from "react";
import type { AgentStudioTaskQuickAction } from "@openducktor/frontend-core/sessions/start/agent-studio-quick-actions";
import { useRequiredTaskWorkflowActions } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import type { useTasksState } from "@/state/app-state-provider";
import type { MergedPullRequestConfirmDialog } from "@/components/features/pull-requests/merged-pull-request-confirm-dialog";

type UseAgentStudioShellTaskActionsArgs = {
  selectedTask: ResolvedTaskCard | null;
  linkingMergedPullRequestTaskId: ReturnType<
    typeof useTasksState
  >["linkingMergedPullRequestTaskId"];
  pendingMergedPullRequest: ReturnType<typeof useTasksState>["pendingMergedPullRequest"];
  syncPullRequests: ReturnType<typeof useTasksState>["syncPullRequests"];
  linkMergedPullRequest: ReturnType<typeof useTasksState>["linkMergedPullRequest"];
  cancelLinkMergedPullRequest: ReturnType<typeof useTasksState>["cancelLinkMergedPullRequest"];
};

export type AgentStudioShellTaskActionsModel = {
  /** Open the details of the selected task. */
  openTaskDetails: () => void;
  /** Opens the approval modal or the shared close confirmation of the selected task. */
  runTaskQuickAction: (action: AgentStudioTaskQuickAction) => void;
  mergedPullRequestModal: ComponentProps<typeof MergedPullRequestConfirmDialog> | null;
  onDetectPullRequest: (taskId: string) => void;
};

export function useAgentStudioShellTaskActions({
  selectedTask,
  linkingMergedPullRequestTaskId,
  pendingMergedPullRequest,
  syncPullRequests,
  linkMergedPullRequest,
  cancelLinkMergedPullRequest,
}: UseAgentStudioShellTaskActionsArgs): AgentStudioShellTaskActionsModel {
  const onDetectPullRequest = useCallback(
    (taskId: string): void => {
      void syncPullRequests(taskId);
    },
    [syncPullRequests],
  );

  const { onOpenTaskDetails, runAction, onConfirmTaskAction } = useRequiredTaskWorkflowActions();
  const selectedTaskId = selectedTask?.id ?? null;
  const openTaskDetails = useCallback((): void => {
    if (selectedTaskId) onOpenTaskDetails(selectedTaskId);
  }, [onOpenTaskDetails, selectedTaskId]);
  const runTaskQuickAction = useCallback(
    (action: AgentStudioTaskQuickAction): void => {
      if (!selectedTask) return;
      if (action.kind === "core") onConfirmTaskAction(selectedTask.id, action.action.confirmation);
      else runAction(selectedTask, action.action);
    },
    [onConfirmTaskAction, runAction, selectedTask],
  );

  const mergedPullRequestModal = useMemo(
    () =>
      pendingMergedPullRequest && {
        ...pendingMergedPullRequest,
        isLinking: pendingMergedPullRequest.taskId === linkingMergedPullRequestTaskId,
        onCancel: cancelLinkMergedPullRequest,
        onConfirm: linkMergedPullRequest,
      },
    [
      cancelLinkMergedPullRequest,
      linkMergedPullRequest,
      linkingMergedPullRequestTaskId,
      pendingMergedPullRequest,
    ],
  );

  return { openTaskDetails, runTaskQuickAction, mergedPullRequestModal, onDetectPullRequest };
}
