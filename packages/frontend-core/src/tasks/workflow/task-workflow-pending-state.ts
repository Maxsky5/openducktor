import type { TaskApprovalModalModel } from "../approval/task-approval-types";
import type { WorkflowPendingState } from "../board/kanban-task-footer";

/** The parts of an approval modal that tell whether its action runs. */
type ApprovalProgress = Pick<TaskApprovalModalModel, "taskId" | "isSubmitting" | "stage"> & {
  isLoading?: boolean;
};

/** The task whose approval loads or submits, or null. */
export function getApprovingTaskId(modal: ApprovalProgress | null): string | null {
  return modal && (modal.isSubmitting || (modal.stage === "approval" && modal.isLoading))
    ? modal.taskId
    : null;
}

/** The workflow actions that run now, so task cards can show their progress. */
export const buildWorkflowPendingState = ({
  isSessionStarting,
  taskApprovalModal,
  humanReviewFeedbackModal,
}: {
  isSessionStarting: boolean;
  taskApprovalModal: ApprovalProgress | null;
  humanReviewFeedbackModal: { taskId: string; isSubmitting: boolean } | null;
}): WorkflowPendingState => ({
  isSessionStarting,
  approvingTaskId: getApprovingTaskId(taskApprovalModal),
  requestingChangesTaskId: humanReviewFeedbackModal?.isSubmitting
    ? humanReviewFeedbackModal.taskId
    : null,
});
