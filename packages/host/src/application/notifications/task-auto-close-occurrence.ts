import type { NotificationOccurrence, TaskAutoCloseFailure } from "@openducktor/contracts";
import type { NotificationWorkspace } from "./workspace-notification-observer";

/** **Task not closed** names the task and opens it on the board. */
export const autoCloseBlockedOccurrence = (
  { workspaceId, workspaceName }: NotificationWorkspace,
  { taskId, failedAt }: TaskAutoCloseFailure,
  title: string | undefined,
): NotificationOccurrence => ({
  occurrenceId: `task.auto_close_blocked:${workspaceId}:${taskId}:${failedAt}`,
  kind: "task.auto_close_blocked",
  workspaceId,
  repositoryLabel: workspaceName,
  task: title ? { id: taskId, title } : { id: taskId },
  // The task shows the full reason, which can be longer than a notification.
  status: "Its pull request merged, but the task could not close. Open the task to see why.",
  navigationTarget: { type: "kanban_task", workspaceId, taskId },
});
