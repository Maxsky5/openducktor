import type { GitMergeMethod, TaskApprovalContext, WorkspaceRef } from "@openducktor/contracts";
import type { PullRequestDraftMode, TaskApprovalMode } from "./task-approval-types";

type TaskApprovalFlowStage = "approval" | "complete_direct_merge" | "missing_worktree";

export type TaskApprovalFlowOpenState = {
  kind: "open";
  phase: "loading" | "ready" | "submitting";
  stage: TaskApprovalFlowStage;
  taskId: string;
  mode: TaskApprovalMode;
  mergeMethod: GitMergeMethod;
  pullRequestDraftMode: PullRequestDraftMode;
  title: string;
  body: string;
  squashCommitMessage: string;
  squashCommitMessageTouched: boolean;
  errorMessage: string | null;
  /** True when the connection lost the result of the last submit. The host may have run it. */
  errorOutcomeUnknown: boolean;
  /** The host undid the recorded merge before its push. It clears with the error. */
  isMergeUndone: boolean;
  approvalContext: TaskApprovalContext | null;
  /** The approval context read failed. Only Close Task works, because it needs no merge data. */
  approvalContextError: string | null;
  workspaceIdentity: WorkspaceRef;
};

export type TaskApprovalFlowReadyState = TaskApprovalFlowOpenState & {
  phase: "ready";
  approvalContext: TaskApprovalContext;
};

export type TaskApprovalFlowInteractiveState = TaskApprovalFlowOpenState & {
  phase: "ready";
};

export type TaskApprovalFlowState = { kind: "closed" } | TaskApprovalFlowOpenState;

type TaskApprovalFlowOpenPayload = {
  taskId: string;
  mode: TaskApprovalMode;
  pullRequestDraftMode: PullRequestDraftMode;
  title: string;
  body: string;
  errorMessage: string | null;
  workspaceIdentity: WorkspaceRef;
};

export type TaskApprovalFlowAction =
  | ({ type: "open_loading" } & TaskApprovalFlowOpenPayload)
  | ({
      type: "load_succeeded";
      approvalContext: TaskApprovalContext;
    } & TaskApprovalFlowOpenPayload)
  | ({ type: "load_missing_worktree" } & TaskApprovalFlowOpenPayload)
  | ({ type: "load_failed"; approvalContextError: string } & TaskApprovalFlowOpenPayload)
  | { type: "close" }
  | { type: "start_submitting" }
  | { type: "return_to_editable"; errorMessage: string | null; errorOutcomeUnknown: boolean }
  | { type: "set_error"; errorMessage: string | null }
  | { type: "set_mode"; mode: TaskApprovalMode }
  | { type: "set_merge_method"; mergeMethod: GitMergeMethod }
  | {
      type: "set_pull_request_draft_mode";
      pullRequestDraftMode: PullRequestDraftMode;
    }
  | { type: "set_title"; title: string }
  | { type: "set_body"; body: string }
  | { type: "set_squash_commit_message"; squashCommitMessage: string }
  | { type: "enter_direct_merge_completion"; approvalContext: TaskApprovalContext }
  | { type: "merge_undone"; approvalContext: TaskApprovalContext; errorMessage: string };

export const CLOSED_TASK_APPROVAL_STATE: TaskApprovalFlowState = {
  kind: "closed",
};

export const isTaskApprovalOpen = (
  state: TaskApprovalFlowState,
): state is TaskApprovalFlowOpenState => state.kind === "open";

export const isTaskApprovalReady = (
  state: TaskApprovalFlowState,
): state is TaskApprovalFlowReadyState =>
  state.kind === "open" && state.phase === "ready" && state.approvalContext !== null;

export const isTaskApprovalInteractive = (
  state: TaskApprovalFlowState,
): state is TaskApprovalFlowInteractiveState => state.kind === "open" && state.phase === "ready";

const buildTaskApprovalLoadingState = (
  payload: TaskApprovalFlowOpenPayload,
): TaskApprovalFlowOpenState => ({
  kind: "open",
  phase: "loading",
  stage: "approval",
  taskId: payload.taskId,
  mode: payload.mode,
  mergeMethod: "merge_commit",
  pullRequestDraftMode: payload.pullRequestDraftMode,
  title: payload.title,
  body: payload.body,
  squashCommitMessage: "",
  squashCommitMessageTouched: false,
  errorMessage: payload.errorMessage,
  errorOutcomeUnknown: false,
  isMergeUndone: false,
  approvalContext: null,
  approvalContextError: null,
  workspaceIdentity: payload.workspaceIdentity,
});

const buildTaskApprovalLoadedState = (
  payload: TaskApprovalFlowOpenPayload & { approvalContext: TaskApprovalContext },
): TaskApprovalFlowOpenState => ({
  ...buildTaskApprovalLoadingState(payload),
  phase: "ready",
  stage: payload.approvalContext.directMerge ? "complete_direct_merge" : "approval",
  mergeMethod: payload.approvalContext.defaultMergeMethod,
  squashCommitMessage: payload.approvalContext.suggestedSquashCommitMessage ?? "",
  approvalContext: payload.approvalContext,
});

/** Changes an open approval. An edit clears the last error, unless it sets a new one. */
const editOpenState = (
  state: TaskApprovalFlowState,
  changes: Partial<TaskApprovalFlowOpenState>,
): TaskApprovalFlowState =>
  state.kind === "open"
    ? {
        ...state,
        errorMessage: null,
        errorOutcomeUnknown: false,
        isMergeUndone: false,
        ...changes,
      }
    : state;

export function taskApprovalFlowReducer(
  state: TaskApprovalFlowState,
  action: TaskApprovalFlowAction,
): TaskApprovalFlowState {
  switch (action.type) {
    case "open_loading":
      return buildTaskApprovalLoadingState(action);
    case "load_succeeded":
      return buildTaskApprovalLoadedState(action);
    case "load_missing_worktree":
      return {
        ...buildTaskApprovalLoadingState(action),
        phase: "ready",
        stage: "missing_worktree",
      };
    case "load_failed":
      return {
        ...buildTaskApprovalLoadingState(action),
        phase: "ready",
        approvalContextError: action.approvalContextError,
      };
    case "close":
      return CLOSED_TASK_APPROVAL_STATE;
    case "start_submitting":
      return state.kind === "open" ? { ...state, phase: "submitting" } : state;
    case "return_to_editable":
      return state.kind === "open" && state.phase === "submitting"
        ? {
            ...state,
            phase: "ready",
            errorMessage: action.errorMessage,
            errorOutcomeUnknown: action.errorOutcomeUnknown,
            isMergeUndone: false,
          }
        : state;
    case "set_error":
      return editOpenState(state, { errorMessage: action.errorMessage });
    case "set_mode":
      return editOpenState(state, { mode: action.mode });
    case "set_merge_method":
      return editOpenState(state, { mergeMethod: action.mergeMethod });
    case "set_pull_request_draft_mode":
      return editOpenState(state, { pullRequestDraftMode: action.pullRequestDraftMode });
    case "set_title":
      return editOpenState(state, { title: action.title });
    case "set_body":
      return editOpenState(state, { body: action.body });
    case "set_squash_commit_message":
      return editOpenState(state, {
        squashCommitMessage: action.squashCommitMessage,
        squashCommitMessageTouched: true,
      });
    case "enter_direct_merge_completion":
      return editOpenState(state, {
        phase: "ready",
        stage: "complete_direct_merge",
        approvalContext: action.approvalContext,
      });
    case "merge_undone":
      if (state.kind !== "open") return state;
      return {
        ...state,
        phase: "ready",
        stage: "approval",
        mode: "direct_merge",
        // The user repeats the same merge, so its choices stay.
        mergeMethod: state.approvalContext?.directMerge?.method ?? state.mergeMethod,
        squashCommitMessage:
          state.squashCommitMessage || (action.approvalContext.suggestedSquashCommitMessage ?? ""),
        errorMessage: action.errorMessage,
        errorOutcomeUnknown: false,
        isMergeUndone: true,
        approvalContext: action.approvalContext,
      };
  }
}
