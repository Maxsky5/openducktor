import type { Dispatch } from "react";
import type { RepositoryGitProviderContext, RunnerId } from "@openducktor/contracts";
import { gitProviderReadError } from "../../review/git-provider-health";
import type {
  TaskApprovalApprovalModalModel,
  TaskApprovalCompletionModalModel,
  TaskApprovalMissingWorktreeModalModel,
  TaskApprovalModalModel,
} from "./task-approval-types";
import type { TaskApprovalFlowAction, TaskApprovalFlowOpenState } from "./task-approval-flow-state";
import { resolveCurrentTaskApprovalMode } from "./task-approval-transition-resolver";

type BuildTaskApprovalModalModelArgs = {
  completeDirectMerge: () => void;
  confirm: () => void;
  dispatch: Dispatch<TaskApprovalFlowAction>;
  reset: () => void;
  resetMissingWorktree: () => void;
  state: TaskApprovalFlowOpenState;
  taskTitle: string;
  taskRunnerId: RunnerId | null;
  /** The label of the one pull request role of the task workflow, or null. */
  pullRequestRoleLabel: string | null;
  /** The label of the available action that resets the task worktree, or null. */
  worktreeResetLabel: string | null;
  /** The effective cleanup choice. Null while its default value loads. */
  removeWorktree: boolean | null;
  onRemoveWorktreeChange: (removeWorktree: boolean) => void;
  gitProviderContext: RepositoryGitProviderContext | undefined;
  gitProviderContextError: Error | null;
};

export const buildTaskApprovalModalModel = ({
  completeDirectMerge,
  confirm,
  dispatch,
  reset,
  resetMissingWorktree,
  state,
  taskTitle,
  taskRunnerId,
  pullRequestRoleLabel,
  worktreeResetLabel,
  removeWorktree,
  onRemoveWorktreeChange,
  gitProviderContext,
  gitProviderContextError,
}: BuildTaskApprovalModalModelArgs): TaskApprovalModalModel => {
  const approvalContext = state.approvalContext;
  const mode = resolveCurrentTaskApprovalMode(state.mode, gitProviderContext);
  const providerReadError = gitProviderReadError(gitProviderContextError);
  let pullRequestSupported = false;
  let pullRequestAvailable = false;
  let pullRequestUnavailableReason: string | null = null;
  if (gitProviderContext?.descriptor.capabilities.supportsPullRequests === true) {
    pullRequestSupported = true;
    pullRequestAvailable =
      providerReadError === null &&
      gitProviderContext.config.enabled &&
      gitProviderContext.health.available;
    if (!pullRequestAvailable) {
      pullRequestUnavailableReason =
        providerReadError ??
        gitProviderContext.health.reason ??
        `${gitProviderContext.descriptor.label} is not available for Pull Requests.`;
    }
  } else if (mode === "pull_request" && gitProviderContext === undefined) {
    pullRequestSupported = true;
    pullRequestUnavailableReason = providerReadError ?? "Checking the current Git provider.";
  }
  const baseModal = {
    open: true,
    taskId: state.taskId,
    taskTitle,
    taskRunnerId,
    isSubmitting: state.phase === "submitting",
    errorMessage: state.errorMessage,
    errorOutcomeUnknown: state.errorOutcomeUnknown,
    removeWorktree,
    onRemoveWorktreeChange,
    onOpenChange: (open: boolean) => {
      if (!open) {
        reset();
      }
    },
  };

  if (state.stage === "missing_worktree") {
    return {
      ...baseModal,
      stage: "missing_worktree",
      resetLabel: worktreeResetLabel,
      onCloseMissingWorktree: confirm,
      onResetMissingWorktree: resetMissingWorktree,
    } satisfies TaskApprovalMissingWorktreeModalModel;
  }

  if (state.stage === "complete_direct_merge") {
    return {
      ...baseModal,
      stage: "complete_direct_merge",
      targetBranch: approvalContext?.targetBranch ?? null,
      publishTarget: approvalContext?.publishTarget ?? null,
      publicationPreview: approvalContext?.publicationPreview ?? null,
      onSkipDirectMergeCompletion: reset,
      onCompleteDirectMerge: completeDirectMerge,
    } satisfies TaskApprovalCompletionModalModel;
  }

  return {
    ...baseModal,
    stage: "approval",
    isLoading: state.phase === "loading",
    isRefreshing: state.isRefreshing,
    mode,
    mergeMethod: state.mergeMethod,
    pullRequestDraftMode: state.pullRequestDraftMode,
    pullRequestRoleLabel,
    pullRequestSupported,
    pullRequestAvailable,
    pullRequestUnavailableReason,
    approvalContextError: state.approvalContextError,
    hasUncommittedChanges: approvalContext?.hasUncommittedChanges ?? false,
    uncommittedFileCount: approvalContext?.uncommittedFileCount ?? 0,
    pullRequestUrl: approvalContext?.pullRequest?.url ?? null,
    title: state.title,
    body: state.body,
    squashCommitMessage: state.squashCommitMessage,
    squashCommitMessageTouched: state.squashCommitMessageTouched,
    hasSuggestedSquashCommitMessage: approvalContext?.suggestedSquashCommitMessage != null,
    targetBranch: approvalContext?.targetBranch ?? null,
    onModeChange: (mode) => dispatch({ type: "set_mode", mode }),
    onMergeMethodChange: (mergeMethod) => dispatch({ type: "set_merge_method", mergeMethod }),
    onPullRequestDraftModeChange: (pullRequestDraftMode) =>
      dispatch({ type: "set_pull_request_draft_mode", pullRequestDraftMode }),
    onTitleChange: (title) => dispatch({ type: "set_title", title }),
    onBodyChange: (body) => dispatch({ type: "set_body", body }),
    onSquashCommitMessageChange: (squashCommitMessage) =>
      dispatch({ type: "set_squash_commit_message", squashCommitMessage }),
    onConfirm: confirm,
  } satisfies TaskApprovalApprovalModalModel;
};
