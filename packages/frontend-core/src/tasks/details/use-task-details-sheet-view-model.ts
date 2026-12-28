import {
  type WorkflowRoleId as AgentRole,
  type ResolvedTaskCard as TaskCard,
  type TaskWorkflowAction,
} from "@openducktor/workflows";
import type { SessionTargetOptions } from "../board/session-target-resolution";
import type { CoreTaskAction } from "../workflow/core-task-actions";
import type { TaskWorkflowActions } from "../workflow/task-workflow-actions-context";
import {
  type UseTaskCloseConfirmDialogResult,
  useTaskCloseConfirmDialog,
} from "./use-task-close-confirm-dialog";
import { type TaskConfirmDialog, useTaskConfirmDialog } from "./use-task-confirm-dialog";
import {
  type UseTaskRemoveWorktreeConfirmDialogResult,
  useTaskRemoveWorktreeConfirmDialog,
} from "./use-task-remove-worktree-confirm-dialog";

export type TaskDetailsSheetViewModel = {
  deleteConfirm: TaskConfirmDialog;
  resetConfirm: TaskConfirmDialog;
  closeConfirm: UseTaskCloseConfirmDialogResult;
  removeWorktreeConfirm: UseTaskRemoveWorktreeConfirmDialogResult;
  runWorkflowAction: (action: TaskWorkflowAction) => void;
  /** Opens the confirmation of a core task action inside the sheet. */
  runCoreTaskAction: (action: CoreTaskAction) => void;
};

export type UseTaskDetailsSheetViewModelOptions = {
  task: TaskCard;
  /** The details view shows. Documents and confirmations load only while it is true. */
  open: boolean;
  /** Called with false after a confirmed action succeeds or a session view opens. */
  onOpenChange: (open: boolean) => void;
  runAction?: TaskWorkflowActions["runAction"] | undefined;
  resolveSessionOptionsByRole?: ((role: AgentRole) => SessionTargetOptions | undefined) | undefined;
  onResetTask?: TaskWorkflowActions["onResetTask"] | undefined;
  onCloseTask?: TaskWorkflowActions["onCloseTask"] | undefined;
  onRemoveTaskWorktree?: TaskWorkflowActions["onRemoveTaskWorktree"] | undefined;
  onDelete?: TaskWorkflowActions["onDelete"] | undefined;
};

export function useTaskDetailsSheetViewModel({
  task,
  open,
  onOpenChange,
  runAction,
  resolveSessionOptionsByRole,
  onResetTask,
  onCloseTask,
  onRemoveTaskWorktree,
  onDelete,
}: UseTaskDetailsSheetViewModelOptions): TaskDetailsSheetViewModel {
  const confirmOptions = {
    task,
    enabled: open,
    onSucceeded: () => onOpenChange(false),
  };
  const deleteConfirm = useTaskConfirmDialog({
    ...confirmOptions,
    action: "delete",
    run: onDelete,
  });
  const resetConfirm = useTaskConfirmDialog({
    ...confirmOptions,
    action: "reset_task",
    run: onResetTask,
  });
  const closeConfirm = useTaskCloseConfirmDialog({
    task,
    enabled: open,
    run: onCloseTask,
    onSucceeded: () => onOpenChange(false),
  });
  const removeWorktreeConfirm = useTaskRemoveWorktreeConfirmDialog({
    task,
    enabled: open,
    run: onRemoveTaskWorktree,
  });
  const runWorkflowAction = (action: TaskWorkflowAction): void => {
    if (!runAction)
      throw new Error("Task details need the task workflow actions to run a workflow action.");
    runAction(task, action, { sessionOptionsOf: resolveSessionOptionsByRole });
    // The session opens in place of the current view, so the sheet must not stay over it.
    if (task.taskWorkflow.viewActionRole(action)) onOpenChange(false);
  };
  // The sheet is not modal, so its confirmations stay inside it to keep focus.
  const runCoreTaskAction = (action: CoreTaskAction): void => {
    if (action.confirmation === "close") closeConfirm.openDialog();
    else resetConfirm.openDialog();
  };

  return {
    deleteConfirm,
    resetConfirm,
    closeConfirm,
    removeWorktreeConfirm,
    runWorkflowAction,
    runCoreTaskAction,
  };
}
