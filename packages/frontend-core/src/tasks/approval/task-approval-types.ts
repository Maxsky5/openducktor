import type { OnTaskCommitted } from "../workflow/task-workflow-continuation";
import type { GitPublicationPreview, GitTargetBranch, RunnerId } from "@openducktor/contracts";
import type { GitConflict, GitConflictAction } from "../../git/contracts";

export type TaskApprovalMode = "direct_merge" | "pull_request" | "close_task";
export type PullRequestDraftMode = "manual" | "generate_ai";
export type TaskApprovalOpenOptions = {
  onCommitted?: OnTaskCommitted | undefined;
  mode?: TaskApprovalMode;
  pullRequestDraftMode?: PullRequestDraftMode;
  errorMessage?: string | null;
};

type TaskApprovalModalBase = {
  open: boolean;
  taskId: string;
  taskTitle: string;
  /** The runner of the task, or null when it runs on the runner of the workspace checkout. */
  taskRunnerId: RunnerId | null;
  isSubmitting: boolean;
  errorMessage: string | null;
  /** True when the connection lost the result of the last submit. The host may have run it. */
  errorOutcomeUnknown: boolean;
  /** The cleanup choice of the close. Null while its default value loads. */
  removeWorktree: boolean | null;
  onRemoveWorktreeChange: (removeWorktree: boolean) => void;
  onOpenChange: (open: boolean) => void;
};

export type TaskApprovalApprovalModalModel = TaskApprovalModalBase & {
  stage: "approval";
  isLoading: boolean;
  /** The form shows the result of its early reads while it reads again. Confirm waits. */
  isRefreshing: boolean;
  mode: TaskApprovalMode;
  mergeMethod: "merge_commit" | "squash" | "rebase";
  pullRequestDraftMode: PullRequestDraftMode;
  /** The label of the one pull request role of the workflow. Null for zero or several roles. */
  pullRequestRoleLabel: string | null;
  pullRequestSupported: boolean;
  pullRequestAvailable: boolean;
  pullRequestUnavailableReason: string | null;
  /** The approval context read failed, so only Close Task is available. */
  approvalContextError: string | null;
  hasUncommittedChanges: boolean;
  uncommittedFileCount: number;
  pullRequestUrl: string | null;
  title: string;
  body: string;
  squashCommitMessage: string;
  squashCommitMessageTouched: boolean;
  hasSuggestedSquashCommitMessage: boolean;
  targetBranch: GitTargetBranch | null;
  onModeChange: (mode: TaskApprovalMode) => void;
  onMergeMethodChange: (mergeMethod: "merge_commit" | "squash" | "rebase") => void;
  onPullRequestDraftModeChange: (mode: PullRequestDraftMode) => void;
  onTitleChange: (value: string) => void;
  onBodyChange: (value: string) => void;
  onSquashCommitMessageChange: (value: string) => void;
  onConfirm: () => void;
};

export type TaskApprovalMissingWorktreeModalModel = TaskApprovalModalBase & {
  stage: "missing_worktree";
  /** The label of the workflow action that resets the task worktree. Null when it has none. */
  resetLabel: string | null;
  onCloseMissingWorktree: () => void;
  onResetMissingWorktree: () => void;
};

export type TaskApprovalCompletionModalModel = TaskApprovalModalBase & {
  stage: "complete_direct_merge";
  targetBranch: GitTargetBranch | null;
  publishTarget: GitTargetBranch | null;
  publicationPreview: GitPublicationPreview | null;
  onSkipDirectMergeCompletion: () => void;
  onCompleteDirectMerge: () => void;
};

export type TaskApprovalModalModel =
  | TaskApprovalApprovalModalModel
  | TaskApprovalMissingWorktreeModalModel
  | TaskApprovalCompletionModalModel;

export type TaskGitConflictDialogModel = {
  open: boolean;
  conflict: GitConflict | null;
  isHandlingConflict: boolean;
  conflictAction: GitConflictAction;
  onOpenChange: (open: boolean) => void;
  onAbort: () => void;
  onAskBuilder: () => void;
};
