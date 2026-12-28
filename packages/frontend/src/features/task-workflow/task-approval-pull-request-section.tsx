import type { MouseEvent, ReactElement } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useOpenPullRequest } from "@/components/features/use-open-pull-request";
import {
  TASK_APPROVAL_COPY as COPY,
  taskApprovalGeneratePullRequestNotice,
  taskApprovalPullRequestDraftOptions,
} from "@openducktor/frontend-core/tasks/approval/task-approval-copy";
import type { TaskApprovalApprovalModalModel } from "@openducktor/frontend-core/tasks/approval/task-approval-types";
import { OptionCard, SECTION_LABEL_CLASS } from "./task-approval-stage-controls";

export function TaskApprovalPullRequestSection({
  model,
}: {
  model: TaskApprovalApprovalModalModel;
}): ReactElement {
  const openPullRequest = useOpenPullRequest();
  const { pullRequestUrl } = model;
  // An auxiliary click opens the link only with the middle button.
  const openExistingPullRequest = (event: MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault();
    if (pullRequestUrl && event.button <= 1) openPullRequest({ url: pullRequestUrl });
  };

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Label className={SECTION_LABEL_CLASS}>{COPY.pullRequestDraftLabel}</Label>
        <div className="grid gap-3 md:grid-cols-2">
          {taskApprovalPullRequestDraftOptions(model.pullRequestRoleLabel).map((option) => (
            <OptionCard
              key={option.value}
              value={option.value}
              selectedValue={model.pullRequestDraftMode}
              label={option.label}
              description={option.description}
              disabled={model.isSubmitting}
              onSelect={model.onPullRequestDraftModeChange}
            />
          ))}
        </div>
      </div>

      {model.pullRequestDraftMode === "manual" ? (
        <div className="grid gap-4 rounded-lg border border-border bg-card p-3">
          <div className="grid gap-2">
            <Label htmlFor="task-approval-pr-title">{COPY.pullRequestTitleLabel}</Label>
            <Input
              id="task-approval-pr-title"
              value={model.title}
              disabled={model.isSubmitting}
              onChange={(event) => model.onTitleChange(event.currentTarget.value)}
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="task-approval-pr-body">{COPY.pullRequestDescriptionLabel}</Label>
            <Textarea
              id="task-approval-pr-body"
              className="min-h-56"
              value={model.body}
              disabled={model.isSubmitting}
              onChange={(event) => model.onBodyChange(event.currentTarget.value)}
            />
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-border bg-muted/30 p-3 text-sm text-muted-foreground">
          {taskApprovalGeneratePullRequestNotice(model.pullRequestRoleLabel)}
        </div>
      )}

      {pullRequestUrl ? (
        <a
          href={pullRequestUrl}
          onClick={openExistingPullRequest}
          onAuxClick={openExistingPullRequest}
          onContextMenu={(event) => event.preventDefault()}
          className="text-sm text-primary-emphasis underline underline-offset-4"
        >
          {COPY.openExistingPullRequest}
        </a>
      ) : null}
    </div>
  );
}
