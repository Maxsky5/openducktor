import { type ReactElement, useMemo } from "react";
import { DialogLoadingContext } from "@/components/ui/dialog-loading-context";
import { useMinimumLoader } from "@openducktor/frontend-core/lib/use-minimum-loader";
import type { TaskApprovalModalModel } from "@openducktor/frontend-core/tasks/approval/task-approval-types";
import { useTaskApprovalReads } from "@openducktor/frontend-core/tasks/approval/use-task-approval-reads";
import { TASK_APPROVAL_LOADING_LABEL } from "./task-approval-stage-controls";
import { TaskApprovalApprovalStage } from "./task-approval-approval-stage";
import { TaskApprovalCompletionStage } from "./task-approval-completion-stage";
import { TaskApprovalMissingWorktreeStage } from "./task-approval-missing-worktree-stage";

/** The approval modal content, with one loader until the reads of the approval end. */
export function TaskApprovalModalPanel({ model }: { model: TaskApprovalModalModel }): ReactElement {
  const { impact, isPreparing: readsPending, mergeCheck } = useTaskApprovalReads(model);
  const isPreparing = useMinimumLoader(readsPending);
  const loading = useMemo(
    () => ({ loading: isPreparing && !model.isSubmitting, label: TASK_APPROVAL_LOADING_LABEL }),
    [isPreparing, model.isSubmitting],
  );

  return (
    <DialogLoadingContext value={loading}>
      {model.stage === "approval" ? (
        <TaskApprovalApprovalStage
          model={model}
          impact={impact}
          isPreparing={isPreparing}
          mergeCheck={mergeCheck}
        />
      ) : null}
      {model.stage === "missing_worktree" ? (
        <TaskApprovalMissingWorktreeStage
          model={model}
          impact={impact.close}
          isPreparing={isPreparing}
          mergeCheck={mergeCheck}
        />
      ) : null}
      {model.stage === "complete_direct_merge" ? (
        <TaskApprovalCompletionStage
          model={model}
          impact={impact.worktree}
          isPreparing={isPreparing}
        />
      ) : null}
    </DialogLoadingContext>
  );
}
