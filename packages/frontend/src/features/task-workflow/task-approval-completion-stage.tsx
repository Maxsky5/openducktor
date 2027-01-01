import { canonicalTargetBranch } from "@openducktor/frontend-core/lib/target-branch";
import {
  TASK_APPROVAL_COPY as COPY,
  directMergeCompletionButtonLabel,
  directMergeCompletionConfirmDisabled,
  directMergeCompletionStageDescription,
  getDirectMergeCompletionContextError,
  taskApprovalPublicationCommitLabel,
} from "@openducktor/frontend-core/tasks/approval/task-approval-copy";
import type { TaskApprovalCompletionModalModel } from "@openducktor/frontend-core/tasks/approval/task-approval-types";
import type { TaskWorktreeImpact } from "@openducktor/frontend-core/tasks/details/use-task-close-impact";
import { ArrowRight, CircleCheckBig, LoaderCircle, Upload } from "lucide-react";
import type { ReactElement } from "react";
import { TaskCleanupChoice } from "@/components/features/task-details/task-close-confirm-content";
import { Button } from "@/components/ui/button";
import { DialogBody, DialogFooter } from "@/components/ui/dialog";
import { STAGE_BODY_CLASS, STAGE_CONTENT_CLASS } from "./task-approval-stage-controls";

/** The stage that publishes a recorded local merge and closes the task. */
export function TaskApprovalCompletionStage({
  model,
  impact,
  isPreparing,
}: {
  model: TaskApprovalCompletionModalModel;
  /** The completion closes the task, so it names the worktree that stays or goes first. */
  impact: TaskWorktreeImpact;
  /** A read of the modal still runs, so the stage shows the loader. */
  isPreparing: boolean;
}): ReactElement {
  const completionContextError = getDirectMergeCompletionContextError(model);
  const ConfirmIcon = model.publishTarget ? Upload : CircleCheckBig;
  const completionActionDisabled = directMergeCompletionConfirmDisabled(model, impact, isPreparing);

  return (
    <>
      <DialogBody className={STAGE_BODY_CLASS}>
        <TaskApprovalCompletionContent
          model={model}
          completionContextError={completionContextError}
          impact={impact}
        />
      </DialogBody>

      <DialogFooter className="mt-0 flex-col gap-3 border-t border-border/80 px-6 py-4 sm:flex-row sm:items-center sm:px-8">
        <p className="text-sm text-muted-foreground">
          {directMergeCompletionStageDescription(model)}
        </p>

        <div className="flex w-full flex-col-reverse gap-2 [&>button]:w-full sm:w-auto sm:flex-row sm:items-center sm:justify-end sm:[&>button]:w-auto">
          <Button
            type="button"
            variant="outline"
            disabled={model.isSubmitting}
            onClick={model.onSkipDirectMergeCompletion}
          >
            {COPY.finishLater}
          </Button>
          <Button
            type="button"
            disabled={completionActionDisabled}
            onClick={model.onCompleteDirectMerge}
          >
            {model.isSubmitting ? (
              <LoaderCircle className="animate-spin" data-icon="inline-start" />
            ) : (
              <ConfirmIcon data-icon="inline-start" />
            )}
            {directMergeCompletionButtonLabel(model)}
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}

function TaskApprovalCompletionContent({
  model,
  completionContextError,
  impact,
}: {
  model: TaskApprovalCompletionModalModel;
  completionContextError: string | null;
  impact: TaskWorktreeImpact;
}): ReactElement {
  const completionErrorMessage = completionContextError ?? model.errorMessage;

  return (
    <div className={STAGE_CONTENT_CLASS}>
      {completionErrorMessage ? (
        <div className="grid gap-1 rounded-lg border border-destructive-border bg-destructive-surface p-3 text-sm text-destructive-surface-foreground">
          <p className="font-semibold">{COPY.completionFailedTitle}</p>
          <p className="text-destructive-muted">{completionErrorMessage}</p>
        </div>
      ) : null}

      {completionContextError ? null : (
        <>
          {model.publishTarget ? (
            <PushSummary target={model.publishTarget} preview={model.publicationPreview} />
          ) : null}

          <TaskCleanupChoice
            impact={impact}
            removeWorktree={model.removeWorktree}
            onRemoveWorktreeChange={model.onRemoveWorktreeChange}
            disabled={model.isSubmitting}
          />
        </>
      )}
    </div>
  );
}

/** The branch that the push sends, the remote branch that gets it, and where the remote is. */
function PushSummary({
  target,
  preview,
}: {
  target: NonNullable<TaskApprovalCompletionModalModel["publishTarget"]>;
  preview: TaskApprovalCompletionModalModel["publicationPreview"];
}): ReactElement {
  return (
    <div
      className="grid gap-1 rounded-lg border border-border bg-card p-3"
      role="group"
      aria-label={COPY.pushLabel}
    >
      <p className="flex flex-wrap items-center gap-2 font-mono text-sm text-foreground">
        <span className="break-all">{target.branch}</span>
        <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-label="to" />
        <span className="break-all">{canonicalTargetBranch(target)}</span>
      </p>
      {preview ? (
        <div className="text-xs leading-5 text-muted-foreground">
          <p>{taskApprovalPublicationCommitLabel(preview.sourceOid)}</p>
          {preview.destinations.map((destination) => (
            <p key={destination.identity} className="break-all">
              {destination.label}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
