import type { GitPullRequestState } from "@openducktor/contracts";
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";

/** The icon of each pull request state, wherever a pull request shows its state. */
export const PULL_REQUEST_STATE_ICONS = {
  open: GitPullRequest,
  draft: GitPullRequestDraft,
  merged: GitMerge,
  closed_unmerged: GitPullRequestClosed,
} satisfies Record<GitPullRequestState, typeof GitPullRequest>;

/** The icon color of each pull request state, in light and dark themes. */
export const PULL_REQUEST_STATE_ICON_CLASS_NAMES = {
  open: "text-success-icon",
  draft: "text-zinc-600 dark:text-zinc-400",
  merged: "text-violet-600 dark:text-violet-400",
  closed_unmerged: "text-rose-600 dark:text-rose-400",
} satisfies Record<GitPullRequestState, string>;
