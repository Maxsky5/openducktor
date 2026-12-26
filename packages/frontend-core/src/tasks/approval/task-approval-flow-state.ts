import type { TaskApprovalContext } from "@openducktor/contracts";
import type { PullRequestDraftMode, TaskApprovalMode } from "./task-approval-types";

type TaskApprovalFlowStage = "approval" | "complete_direct_merge" | "missing_worktree";
export type TaskApprovalMergeMethod = "merge_commit" | "squash" | "rebase";

export type TaskApprovalWorkspaceIdentity = {
  workspaceId: string;
};

export type TaskApprovalFlowOpenState = {
  kind: "open";
  phase: "loading" | "ready" | "submitting";
  stage: TaskApprovalFlowStage;
  taskId: string;
  mode: TaskApprovalMode;
  mergeMethod: TaskApprovalMergeMethod;
  pullRequestDraftMode: PullRequestDraftMode;
  title: string;
  body: string;
  squashCommitMessage: string;
  squashCommitMessageTouched: boolean;
  errorMessage: string | null;
  /** True when the connection lost the result of the last submit. The host may have run it. */
  errorOutcomeUnknown: boolean;
  approvalContext: TaskApprovalContext | null;
  /** The approval context read failed. Only Close Task works, because it needs no merge data. */
  approvalContextError: string | null;
  workspaceIdentity: TaskApprovalWorkspaceIdentity;
  /** The form shows the result of its early reads while it reads again. */
  isRefreshing: boolean;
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
  workspaceIdentity: TaskApprovalWorkspaceIdentity;
};

export type TaskApprovalFlowAction =
  | ({ type: "open_loading" } & TaskApprovalFlowOpenPayload)
  | ({
      type: "load_succeeded";
      approvalContext: TaskApprovalContext;
    } & TaskApprovalFlowOpenPayload)
  /** Shows the result of early reads. `load_refreshed` follows when the reads end. */
  | ({
      type: "show_early";
      approvalContext: TaskApprovalContext;
    } & TaskApprovalFlowOpenPayload)
  | ({
      type: "load_refreshed";
      approvalContext: TaskApprovalContext;
      /** The mode that the early reads chose. */
      earlyMode: TaskApprovalMode;
    } & TaskApprovalFlowOpenPayload)
  | ({ type: "load_missing_worktree" } & TaskApprovalFlowOpenPayload)
  | ({ type: "load_failed"; approvalContextError: string } & TaskApprovalFlowOpenPayload)
  | { type: "close" }
  | { type: "start_submitting" }
  | { type: "return_to_editable"; errorMessage: string | null; errorOutcomeUnknown: boolean }
  | { type: "set_error"; errorMessage: string | null }
  | { type: "set_mode"; mode: TaskApprovalMode }
  | { type: "set_merge_method"; mergeMethod: TaskApprovalMergeMethod }
  | {
      type: "set_pull_request_draft_mode";
      pullRequestDraftMode: PullRequestDraftMode;
    }
  | { type: "set_title"; title: string }
  | { type: "set_body"; body: string }
  | { type: "set_squash_commit_message"; squashCommitMessage: string }
  | { type: "enter_direct_merge_completion"; approvalContext: TaskApprovalContext };

export const CLOSED_TASK_APPROVAL_STATE: TaskApprovalFlowState = {
  kind: "closed",
};

const resolveTaskApprovalStage = (
  approvalContext: TaskApprovalContext | null,
): TaskApprovalFlowStage => (approvalContext?.directMerge ? "complete_direct_merge" : "approval");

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
  approvalContext: null,
  approvalContextError: null,
  workspaceIdentity: payload.workspaceIdentity,
  isRefreshing: false,
});

const buildTaskApprovalLoadedState = (
  payload: TaskApprovalFlowOpenPayload & { approvalContext: TaskApprovalContext },
): TaskApprovalFlowOpenState => ({
  kind: "open",
  phase: "ready",
  stage: resolveTaskApprovalStage(payload.approvalContext),
  taskId: payload.taskId,
  mode: payload.mode,
  mergeMethod: payload.approvalContext.defaultMergeMethod,
  pullRequestDraftMode: payload.pullRequestDraftMode,
  title: payload.title,
  body: payload.body,
  squashCommitMessage: payload.approvalContext.suggestedSquashCommitMessage ?? "",
  squashCommitMessageTouched: false,
  errorMessage: payload.errorMessage,
  errorOutcomeUnknown: false,
  approvalContext: payload.approvalContext,
  approvalContextError: null,
  workspaceIdentity: payload.workspaceIdentity,
  isRefreshing: false,
});

const buildMissingWorktreeState = (
  payload: TaskApprovalFlowOpenPayload,
): TaskApprovalFlowOpenState => ({
  kind: "open",
  phase: "ready",
  stage: "missing_worktree",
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
  approvalContext: null,
  approvalContextError: null,
  workspaceIdentity: payload.workspaceIdentity,
  isRefreshing: false,
});

/** The reads of the open form ended. A field that the user changed since the opening stays. */
const keepApprovalEdits = (
  shown: TaskApprovalFlowState,
  loaded: TaskApprovalFlowOpenState,
  earlyMode: TaskApprovalMode,
): TaskApprovalFlowOpenState => {
  if (shown.kind !== "open") return loaded;
  const keepsMergeMethod = shown.mergeMethod !== shown.approvalContext?.defaultMergeMethod;
  return {
    ...loaded,
    mode: shown.mode === earlyMode ? loaded.mode : shown.mode,
    mergeMethod: keepsMergeMethod ? shown.mergeMethod : loaded.mergeMethod,
    pullRequestDraftMode: shown.pullRequestDraftMode,
    title: shown.title,
    body: shown.body,
    squashCommitMessage: shown.squashCommitMessageTouched
      ? shown.squashCommitMessage
      : loaded.squashCommitMessage,
    squashCommitMessageTouched: shown.squashCommitMessageTouched,
  };
};

export function taskApprovalFlowReducer(
  state: TaskApprovalFlowState,
  action: TaskApprovalFlowAction,
): TaskApprovalFlowState {
  switch (action.type) {
    case "open_loading":
      return buildTaskApprovalLoadingState(action);
    case "load_succeeded":
      return buildTaskApprovalLoadedState(action);
    case "show_early":
      return { ...buildTaskApprovalLoadedState(action), isRefreshing: true };
    case "load_refreshed":
      return keepApprovalEdits(state, buildTaskApprovalLoadedState(action), action.earlyMode);
    case "load_missing_worktree":
      return buildMissingWorktreeState(action);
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
          }
        : state;
    case "set_error":
      return state.kind === "open"
        ? { ...state, errorMessage: action.errorMessage, errorOutcomeUnknown: false }
        : state;
    case "set_mode":
      return state.kind === "open"
        ? { ...state, mode: action.mode, errorMessage: null, errorOutcomeUnknown: false }
        : state;
    case "set_merge_method":
      return state.kind === "open"
        ? {
            ...state,
            mergeMethod: action.mergeMethod,
            errorMessage: null,
            errorOutcomeUnknown: false,
          }
        : state;
    case "set_pull_request_draft_mode":
      return state.kind === "open"
        ? {
            ...state,
            pullRequestDraftMode: action.pullRequestDraftMode,
            errorMessage: null,
            errorOutcomeUnknown: false,
          }
        : state;
    case "set_title":
      return state.kind === "open"
        ? { ...state, title: action.title, errorMessage: null, errorOutcomeUnknown: false }
        : state;
    case "set_body":
      return state.kind === "open"
        ? { ...state, body: action.body, errorMessage: null, errorOutcomeUnknown: false }
        : state;
    case "set_squash_commit_message":
      return state.kind === "open"
        ? {
            ...state,
            squashCommitMessage: action.squashCommitMessage,
            squashCommitMessageTouched: true,
            errorMessage: null,
            errorOutcomeUnknown: false,
          }
        : state;
    case "enter_direct_merge_completion":
      return state.kind === "open"
        ? {
            ...state,
            phase: "ready",
            stage: "complete_direct_merge",
            approvalContext: action.approvalContext,
            errorMessage: null,
            errorOutcomeUnknown: false,
          }
        : state;
    default:
      return state;
  }
}
