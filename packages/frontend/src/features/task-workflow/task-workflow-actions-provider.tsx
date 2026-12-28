import { type PropsWithChildren, type ReactElement } from "react";
import { SessionStartModal } from "@/components/features/agents/session-start-modal";
import { TaskCreateModal } from "@/components/features/task-create/task-create-modal";
import { TaskDetailsSheetController } from "@/components/features/task-details/task-details-sheet-controller";
import { GitConflictDialog } from "@/features/git-conflict-resolution";
import { HumanReviewFeedbackModal } from "@/features/human-review-feedback/human-review-feedback-modal";
import { TaskApprovalModal } from "./task-approval-modal";
import { TaskResetImplementationModal } from "./task-reset-implementation-modal";
import { TaskConfirmDialogHost } from "./task-confirm-dialog-host";
import {
  TaskWorkflowActionsContext,
  TaskWorkflowDialogOwnerContext,
} from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { useTaskWorkflowActionsController } from "./use-task-workflow-actions-controller";

export function TaskWorkflowActionsProvider({ children }: PropsWithChildren): ReactElement {
  const controller = useTaskWorkflowActionsController();
  const { present: composerPresent, ...composer } = controller.composer;

  return (
    <TaskWorkflowActionsContext.Provider value={controller.actions}>
      <TaskWorkflowDialogOwnerContext.Provider value={controller.workflowDialogOwner}>
        {children}
        {composerPresent ? <TaskCreateModal {...composer} /> : null}
        <HumanReviewFeedbackModal model={controller.humanReviewFeedbackModal} />
        {controller.sessionStartModal ? (
          <SessionStartModal model={controller.sessionStartModal} />
        ) : null}
        <TaskApprovalModal model={controller.taskApprovalModal} />
        <TaskResetImplementationModal model={controller.resetImplementationModal} />
        <TaskConfirmDialogHost model={controller.taskConfirmDialog} />
        <TaskDetailsSheetController
          ref={controller.taskDetailsSheet.ref}
          activeWorkspace={controller.taskDetailsSheet.activeWorkspace}
          allTasks={controller.taskDetailsSheet.allTasks}
        />
        {controller.taskGitConflictDialog?.conflict && controller.gitConflictActions ? (
          <GitConflictDialog
            conflict={controller.taskGitConflictDialog.conflict}
            open={controller.taskGitConflictDialog.open}
            onOpenChange={controller.taskGitConflictDialog.onOpenChange}
            actions={controller.gitConflictActions}
            testId="task-workflow-git-conflict-modal"
          />
        ) : null}
      </TaskWorkflowDialogOwnerContext.Provider>
    </TaskWorkflowActionsContext.Provider>
  );
}
