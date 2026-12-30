import {
  useTransferProgress,
  phaseLabel,
} from "@openducktor/frontend-core/queries/runner-transfer";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { type ReactElement, useEffect, useRef, useState } from "react";
import type { KanbanTaskSession } from "@openducktor/frontend-core/tasks/board/kanban-task-activity";
import { taskDetailsWorkflowActions } from "@openducktor/frontend-core/tasks/details/task-details-sheet-model";
import {
  resolveHistoricalSessionRoles,
  resolveSessionTargetOptions,
} from "@openducktor/frontend-core/tasks/board/session-target-resolution";
import { TaskCloseConfirmDialog } from "@/components/features/task-details/task-close-confirm-dialog";
import { TaskDeleteConfirmDialog } from "@/components/features/task-details/task-delete-confirm-dialog";
import { TaskResetConfirmDialog } from "@/components/features/task-details/task-reset-confirm-dialog";
import { TaskRemoveWorktreeConfirmDialog } from "@/components/features/task-details/task-remove-worktree-confirm-dialog";
import { TaskReadError } from "@/components/features/task-details/task-close-confirm-content";
import { TaskDetailsSheetBody } from "@/components/features/task-details/task-details-sheet-body";
import { TaskDetailsSheetFooter } from "@/components/features/task-details/task-details-sheet-footer";
import {
  TaskDetailsSheetFrame,
  useTaskDetailsSheetClaimDialog,
} from "@/components/features/task-details/task-details-sheet-frame";
import { TaskDetailsSheetHeader } from "@/components/features/task-details/task-details-sheet-header";
import type { TaskDetailsSheetProps } from "@/components/features/task-details/task-details-sheet-types";
import { useTaskDetailsSheetViewModel } from "@openducktor/frontend-core/tasks/details/use-task-details-sheet-view-model";
import { useDialogOpen } from "@/components/ui/dialog-root";
import { SheetDescription, SheetHeader } from "@/components/ui/sheet";
import {
  type TaskWorkflowActions,
  useRequiredTaskWorkflowActions,
} from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { useTaskDetailsHistoricalSessions } from "@/features/task-workflow/use-task-details-historical-sessions";
import { canDetectTaskPullRequest } from "@openducktor/frontend-core/tasks/presentation/task-display";

const EMPTY_TASK_SESSIONS: KanbanTaskSession[] = [];

export function TaskDetailsSheet({
  task,
  open,
  ...contentProps
}: TaskDetailsSheetProps): ReactElement {
  // The controller clears the task when it closes the sheet. Keep the last task for the exit.
  // Radix unmounts the closed content, so the held task runs no queries.
  const [lastTask, setLastTask] = useState(task);
  if (task && task !== lastTask) setLastTask(task);
  const shownTask = task ?? lastTask;
  return (
    <TaskDetailsSheetFrame open={open} onOpenChange={contentProps.onOpenChange}>
      {shownTask ? <TaskDetailsSheetContent {...contentProps} task={shownTask} /> : null}
    </TaskDetailsSheetFrame>
  );
}

/** The task details inside `TaskDetailsSheetFrame`, with the task's confirm dialogs. */
export function TaskDetailsSheetContent(
  props: Omit<TaskDetailsSheetProps, "open" | "task"> & { task: TaskCard },
): ReactElement {
  const workflowActions = useRequiredTaskWorkflowActions();
  const { activeWorkspace = null, task, onOpenChange, onDelete = workflowActions.onDelete } = props;
  const taskId = task.id;
  const { move, progress } = useTransferProgress(
    activeWorkspace ? { kind: "task", workspaceId: activeWorkspace.workspaceId, taskId } : null,
  );
  const open = useDialogOpen("TaskDetailsSheetContent", "TaskDetailsSheetFrame");
  const claimDialog = useTaskDetailsSheetClaimDialog();
  const taskSessions = workflowActions.taskSessionsByTaskId.get(taskId) ?? EMPTY_TASK_SESSIONS;
  const activeSession = workflowActions.activeTaskSessionContextByTaskId.get(taskId);
  const historicalSessions = useTaskDetailsHistoricalSessions({
    workspaceId: activeWorkspace?.workspaceId ?? null,
    taskId,
  });
  useTaskDetailsCloseRegistration(workflowActions.registerTaskDetailsClose, taskId, onOpenChange);
  const viewModel = useTaskDetailsSheetViewModel({
    task,
    open,
    onOpenChange,
    ...workflowActions,
    onDelete,
    resolveSessionOptionsByRole: (role) =>
      resolveSessionTargetOptions(historicalSessions, taskSessions, role),
  });

  return (
    <>
      <SheetDescription className="sr-only">
        Inspect task details and workflow actions.
      </SheetDescription>
      <SheetHeader className="border-b border-border bg-dialog px-5 py-4">
        {progress && (
          <p role="status" className="text-sm text-muted-foreground">
            {phaseLabel(progress)}
          </p>
        )}
        <TaskDetailsSheetHeader
          task={task}
          workspaceId={activeWorkspace?.workspaceId ?? null}
          taskLabels={task.labels}
          gitProviderContext={workflowActions.gitProviderContext}
          gitProviderReadError={workflowActions.gitProviderReadError}
          onDetectPullRequest={
            canDetectTaskPullRequest(task)
              ? () => workflowActions.onDetectPullRequest(taskId)
              : undefined
          }
          onUnlinkPullRequest={() => workflowActions.onUnlinkPullRequest(taskId)}
          isDetectingPullRequest={workflowActions.detectingPullRequestTaskIds.has(taskId)}
          isUnlinkingPullRequest={workflowActions.unlinkingPullRequestTaskIds.has(taskId)}
        />
      </SheetHeader>

      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <TaskDetailsSheetBody
          task={task}
          {...(activeWorkspace ? { workspaceId: activeWorkspace.workspaceId } : {})}
        />
      </div>

      {viewModel.removeWorktreeConfirm.sheetReadError ? (
        <div className="border-t border-border bg-dialog px-5 py-2">
          <TaskReadError read={viewModel.removeWorktreeConfirm.sheetReadError} />
        </div>
      ) : null}
      <TaskDetailsSheetFooter
        moveLabel={progress ? phaseLabel(progress) : undefined}
        onMove={
          move && activeWorkspace
            ? () =>
                move({ kind: "task", workspaceId: activeWorkspace.workspaceId, taskId: task.id })
            : undefined
        }
        task={task}
        onOpenChange={onOpenChange}
        includeActions={taskDetailsWorkflowActions(task)}
        hasActiveSession={activeSession !== undefined}
        activeSessionRole={activeSession?.role}
        historicalSessionRoles={resolveHistoricalSessionRoles(historicalSessions)}
        onEdit={(editTaskId) => claimDialog(() => workflowActions.onEdit(editTaskId))}
        onWorkflowAction={(action) => claimDialog(() => viewModel.runWorkflowAction(action))}
        onCoreTaskAction={viewModel.runCoreTaskAction}
        onRemoveWorktreeSelect={
          viewModel.removeWorktreeConfirm.isAvailable
            ? viewModel.removeWorktreeConfirm.openDialog
            : undefined
        }
        onDeleteSelect={viewModel.deleteConfirm.openDialog}
      />

      {/* Inside the sheet content, so the non-modal sheet treats focus in them as its own. */}
      <TaskDeleteConfirmDialog {...viewModel.deleteConfirm.dialog} task={task} />
      <TaskResetConfirmDialog {...viewModel.resetConfirm.dialog} task={task} />
      <TaskCloseConfirmDialog {...viewModel.closeConfirm.dialog} />
      <TaskRemoveWorktreeConfirmDialog {...viewModel.removeWorktreeConfirm.dialog} />
    </>
  );
}

function useTaskDetailsCloseRegistration(
  registerTaskDetailsClose: TaskWorkflowActions["registerTaskDetailsClose"],
  taskId: string,
  onOpenChange: TaskDetailsSheetProps["onOpenChange"],
): void {
  const onOpenChangeRef = useRef(onOpenChange);
  useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  }, [onOpenChange]);
  useEffect(
    () => registerTaskDetailsClose(taskId, () => onOpenChangeRef.current(false)),
    [registerTaskDetailsClose, taskId],
  );
}
