import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import type { QueryClient } from "@tanstack/react-query";
import { agentSessionListQueryOptions } from "../../queries/agent-sessions";
import { taskWorktreeQueryOptions } from "../../queries/build-runtime";
import { DIALOG_READ_FRESH_MS, startEarlyDialogRead } from "../../queries/early-dialog-read";
import { taskApprovalContextQueryOptions } from "../../queries/task-approval";
import { taskMergeStatusQueryOptions } from "../../queries/task-merge-status";
import { taskStopImpactQueryOptions } from "../../queries/task-stop-impact";
import { taskWorktreeCleanupImpactQueryOptions } from "../../queries/task-worktree-cleanup-impact";
import { taskWorktreeOwnersQueryOptions } from "../../queries/task-worktree-owners";
import { taskTerminalImpactQueryOptions } from "../../queries/terminals";
import type { ActiveWorkspace } from "../../types/session-slices";
import { taskRunnerId } from "../../workspaces/workspace-runner";
import type { CoreTaskAction } from "./core-task-actions";
import type { TaskConfirmAction } from "./task-confirm-actions";

/** A task action of a control: a workflow action, a core action, or Delete Task. */
export type TaskActionTarget =
  | { kind: "workflow"; action: string }
  | { kind: "core"; action: Pick<CoreTaskAction, "confirmation"> }
  | { kind: "delete" };

/**
 * Starts the reads of the dialog that a task action opens, before the user runs the action. An
 * action without such a dialog starts nothing. The Git provider read is not one of them: it can
 * call the provider, and other views show its failure.
 */
export function startTaskDialogReads(
  queryClient: QueryClient,
  workspace: ActiveWorkspace,
  task: TaskCard,
  target: TaskActionTarget,
): void {
  if (target.kind === "delete") return startConfirmReads(queryClient, workspace, task, "delete");
  if (target.kind === "core") {
    const { confirmation } = target.action;
    return confirmation === "close"
      ? startCloseReads(queryClient, workspace, task)
      : startConfirmReads(queryClient, workspace, task, confirmation);
  }
  const action = task.taskWorkflow.action(target.action);
  if (action.kind === "approval") {
    startCloseReads(queryClient, workspace, task);
    startEarlyDialogRead(queryClient, {
      ...taskApprovalContextQueryOptions(workspace, task.id),
      staleTime: DIALOG_READ_FRESH_MS,
    });
  } else if (action.kind === "event" && task.taskWorkflow.worktreeReset(action.eventId)) {
    startConfirmReads(queryClient, workspace, task, "reset_implementation", action.eventId);
  }
}

/** The reads of `useTaskApprovalImpact`, which the close confirmation and the approval use. */
function startCloseReads(
  queryClient: QueryClient,
  workspace: ActiveWorkspace,
  task: TaskCard,
): void {
  const { workspaceId } = workspace;
  const input = { workspaceId, taskIds: [task.id], preview: { operation: "close" as const } };
  startEarlyDialogRead(queryClient, {
    ...taskWorktreeCleanupImpactQueryOptions({ workspaceId, taskId: task.id }),
    staleTime: DIALOG_READ_FRESH_MS,
  });
  startTerminalRead(queryClient, workspace, task);
  startEarlyDialogRead(queryClient, taskWorktreeOwnersQueryOptions(input));
  startEarlyDialogRead(queryClient, taskStopImpactQueryOptions(input));
  startEarlyDialogRead(queryClient, taskMergeStatusQueryOptions({ workspaceId }));
}

/** The reads of `useTaskCleanupImpact`, `useTaskStopImpact`, and `useTaskWorktreeOwners`. */
function startConfirmReads(
  queryClient: QueryClient,
  workspace: ActiveWorkspace,
  task: TaskCard,
  ...[operation, eventId]: [TaskConfirmAction] | ["reset_implementation", string]
): void {
  const { workspaceId } = workspace;
  const preview = operation === "reset_implementation" ? { operation, eventId } : { operation };
  const input = { workspaceId, taskIds: [task.id], preview };
  startEarlyDialogRead(queryClient, agentSessionListQueryOptions({ workspaceId }, task.id));
  startEarlyDialogRead(queryClient, taskWorktreeQueryOptions({ workspaceId, taskId: task.id }));
  startTerminalRead(queryClient, workspace, task);
  startEarlyDialogRead(queryClient, taskStopImpactQueryOptions(input));
  startEarlyDialogRead(queryClient, taskWorktreeOwnersQueryOptions(input));
}

const startTerminalRead = (
  queryClient: QueryClient,
  workspace: ActiveWorkspace,
  task: TaskCard,
): void =>
  startEarlyDialogRead(
    queryClient,
    taskTerminalImpactQueryOptions({
      runnerId: taskRunnerId(task, workspace),
      workspaceId: workspace.workspaceId,
      taskId: task.id,
    }),
  );
