import type {
  PullRequest,
  WorkflowIcon,
  WorkflowIssueTypeDefinition,
} from "@openducktor/contracts";
import {
  PULL_REQUEST_STATE_LABELS,
  pullRequestLabel,
} from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import type { IconName } from "@/ui/icon-names";

/** The label and icon of a badge. `task-chip-paint.ts` has its colors. */
export type BadgePaint = { label: string; icon: IconName };

const ISSUE_TYPE_ICONS = new Map<WorkflowIcon, IconName>([
  ["feature", "sparkles"],
  ["bug", "bug"],
  ["task", "square-check"],
]);

export const issueTypePaint = (
  choice: Pick<WorkflowIssueTypeDefinition, "icon" | "label">,
): BadgePaint => ({
  label: choice.label,
  icon: (choice.icon && ISSUE_TYPE_ICONS.get(choice.icon)) || "file-text",
});

const PULL_REQUEST_STATE_ICONS = {
  open: "git-pull-request",
  draft: "git-pull-request-draft",
  merged: "git-merge",
  closed_unmerged: "git-pull-request-closed",
} as const satisfies Record<PullRequest["state"], IconName>;

export type PullRequestPaint = BadgePaint & { stateLabel: string };

export const pullRequestPaint = (
  pullRequest: Pick<PullRequest, "number" | "state">,
): PullRequestPaint => ({
  label: pullRequestLabel(pullRequest),
  stateLabel: PULL_REQUEST_STATE_LABELS[pullRequest.state],
  icon: PULL_REQUEST_STATE_ICONS[pullRequest.state],
});
