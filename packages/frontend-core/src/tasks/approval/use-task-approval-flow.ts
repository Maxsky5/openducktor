import type { TaskCard as WireTaskCard } from "@openducktor/contracts";
import type { OnTaskCommitted } from "../workflow/task-workflow-continuation";
import type { GitConflictAssistanceResult } from "../../git/conflicts/conflict-assistance";
import type {
  PullRequest,
  RepositoryGitProviderContext,
  TaskApprovalContext,
} from "@openducktor/contracts";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useReducer, useRef } from "react";
import type { GitConflict } from "../../git/contracts";
import { errorMessage } from "../../lib/errors";
import { useSingleFlight } from "../../lib/use-single-flight";
import {
  loadTaskApprovalContextFromQuery,
  taskApprovalContextQueryOptions,
} from "../../queries/task-approval";
import { taskMergeStatusQueryOptions } from "../../queries/task-merge-status";
import { isOutcomeUnknown } from "../../lib/command-outcome";
import type { ActiveWorkspace } from "../../types/session-slices";
import { useTaskCloseChoice } from "../details/use-task-close-impact";
import { findTaskMergeStatus } from "../presentation/task-merge-status";
import { earlyCloseReads } from "../workflow/task-dialog-reads";
import { earlyDialogResult } from "../../queries/early-dialog-read";
import { repositoryGitProviderContextQueryOptions } from "../../queries/git-provider-context";
import type {
  TaskApprovalModalModel,
  TaskApprovalMode,
  TaskApprovalOpenOptions,
  TaskGitConflictDialogModel,
} from "./task-approval-types";
import {
  completeDirectMergeApproval,
  submitDirectMergeApproval,
} from "./task-approval-flow-direct-merge";
import { submitPullRequestApproval } from "./task-approval-flow-pull-request";
import {
  CLOSED_TASK_APPROVAL_STATE,
  isTaskApprovalInteractive,
  isTaskApprovalOpen,
  isTaskApprovalReady,
  taskApprovalFlowReducer,
  type TaskApprovalWorkspaceIdentity,
} from "./task-approval-flow-state";
import { buildTaskApprovalModalModel } from "./task-approval-modal-model";
import {
  resolveCurrentTaskApprovalMode,
  resolveTaskApprovalOpenMode,
  resolveTaskApprovalSubmissionRoute,
} from "./task-approval-transition-resolver";
import { useTaskApprovalGitConflictFlow } from "./use-task-approval-git-conflict-flow";
import { useClientConnection, useHostClient } from "../../connection/client-connection-react";
import { pullRequestRoleLabel, type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import type { CloseTaskOptions } from "../../types/task-close";
import { availableWorktreeResetAction } from "../workflow/task-action-destination";

type UseTaskApprovalFlowArgs = {
  activeWorkspace: ActiveWorkspace | null;
  gitProviderContext: RepositoryGitProviderContext | undefined;
  gitProviderContextError: Error | null;
  loadGitProviderContext: () => Promise<RepositoryGitProviderContext>;
  tasks: TaskCard[];
  requestPullRequestGeneration: (taskId: string) => Promise<string | undefined>;
  closeTask: (taskId: string, options: CloseTaskOptions) => Promise<WireTaskCard>;
  /** Opens the confirmation of an event whose `worktree.reset` effect resets the implementation. */
  openResetImplementation: (taskId: string, eventId: string) => boolean;
  onResolveGitConflict?: (
    conflict: GitConflict,
    taskId: string,
  ) => Promise<GitConflictAssistanceResult>;
  /** Shows the created pull request. A platform can offer to open it. */
  showPullRequestCreated: (pullRequest: PullRequest) => void;
  /** Shows a failed Git provider read. `retry` opens the approval again. */
  showGitProviderContextLoadFailure: (description: string, retry: () => void) => void;
};

type UseTaskApprovalFlowResult = {
  taskApprovalModal: TaskApprovalModalModel | null;
  taskGitConflictDialog: TaskGitConflictDialogModel | null;
  openTaskApproval: (taskId: string, options?: TaskApprovalOpenOptions) => void;
};

/**
 * The first content of an approval from early reads, or null. A recorded merge or a missing
 * worktree waits for the reads of the opening.
 */
const earlyTaskApproval = (
  queryClient: QueryClient,
  workspace: ActiveWorkspace,
  task: TaskCard,
): { mode: TaskApprovalMode; approvalContext: TaskApprovalContext } | null => {
  const reads = earlyCloseReads(queryClient, workspace, task);
  const context = earlyDialogResult(
    queryClient,
    taskApprovalContextQueryOptions(workspace, task.id),
  );
  const provider = earlyDialogResult(
    queryClient,
    repositoryGitProviderContextQueryOptions(workspace),
  );
  if (!reads || context?.outcome !== "ready" || context.approvalContext.directMerge) return null;
  if (provider !== null) return null;
  const mergeStatus = findTaskMergeStatus(reads.mergeStatus, task.id);
  return {
    mode: mergeStatus?.result.kind === "merged" ? "close_task" : "direct_merge",
    approvalContext: context.approvalContext,
  };
};

const hasSameWorkspaceIdentity = (
  left: TaskApprovalWorkspaceIdentity | null,
  right: TaskApprovalWorkspaceIdentity | null,
): boolean => left?.workspaceId === right?.workspaceId;

export function useTaskApprovalFlow({
  activeWorkspace,
  gitProviderContext,
  gitProviderContextError,
  loadGitProviderContext,
  tasks,
  requestPullRequestGeneration,
  closeTask,
  openResetImplementation,
  onResolveGitConflict = async (): Promise<GitConflictAssistanceResult> => {
    throw new Error(
      "onResolveGitConflict handler is required to use the Ask Builder conflict-resolution path.",
    );
  },
  showPullRequestCreated,
  showGitProviderContextLoadFailure,
}: UseTaskApprovalFlowArgs): UseTaskApprovalFlowResult {
  const host = useHostClient();
  const { backgroundOperations, feedback } = useClientConnection();
  const queryClient = useQueryClient();
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;
  const workspaceIdentity = useMemo(
    () => (activeWorkspaceId ? { workspaceId: activeWorkspaceId } : null),
    [activeWorkspaceId],
  );
  const [state, dispatch] = useReducer(taskApprovalFlowReducer, CLOSED_TASK_APPROVAL_STATE);
  // One approval command at a time, so a double tap approves or merges once.
  const submitFlight = useSingleFlight();
  const openTask = isTaskApprovalOpen(state)
    ? tasks.find((entry) => entry.id === state.taskId)
    : undefined;
  // The choice stays for the modal. Each opening starts from the task override or the global
  // setting again.
  const closeChoice = useTaskCloseChoice(openTask?.removeWorktreeOnClose ?? null);
  const { resetChoice: resetCloseChoice } = closeChoice;
  const removeWorktree = isTaskApprovalOpen(state) ? closeChoice.removeWorktree : null;
  const continuationRef = useRef<OnTaskCommitted | undefined>(undefined);
  const approvalRequestVersionRef = useRef(0);
  const workspaceIdentityRef = useRef<TaskApprovalWorkspaceIdentity | null>(workspaceIdentity);

  const reset = useCallback(() => {
    approvalRequestVersionRef.current += 1;
    continuationRef.current = undefined;
    dispatch({ type: "close" });
  }, []);

  /** Without a committed task, the approval event has not run, so no following launch starts. */
  const completeApproval = useCallback(
    async (committed?: WireTaskCard) => {
      const continuation = continuationRef.current;
      // Keep the sheet mounted while the committed task loads and its next form opens.
      if (committed) await continuation?.(committed);
      reset();
    },
    [reset],
  );

  useLayoutEffect(() => {
    if (hasSameWorkspaceIdentity(workspaceIdentityRef.current, workspaceIdentity)) {
      return;
    }
    workspaceIdentityRef.current = workspaceIdentity;
    reset();
  }, [reset, workspaceIdentity]);

  const isApprovalRequestCurrent = useCallback(
    (requestVersion: number, requestWorkspace: TaskApprovalWorkspaceIdentity): boolean =>
      approvalRequestVersionRef.current === requestVersion &&
      hasSameWorkspaceIdentity(workspaceIdentityRef.current, requestWorkspace),
    [],
  );

  const openTaskApproval = useCallback(
    function openTaskApprovalRequest(taskId: string, options?: TaskApprovalOpenOptions): void {
      if (
        !workspaceIdentity ||
        !hasSameWorkspaceIdentity(workspaceIdentityRef.current, workspaceIdentity)
      ) {
        return;
      }

      const requestWorkspace = workspaceIdentity;
      const task = tasks.find((entry) => entry.id === taskId);
      const requestVersion = ++approvalRequestVersionRef.current;
      const title = task?.title ?? "";
      const body = task?.description ?? "";
      const pullRequestDraftMode = options?.pullRequestDraftMode ?? "generate_ai";
      const openErrorMessage = options?.errorMessage ?? null;
      const initialMode =
        options?.mode ??
        (gitProviderContext
          ? resolveTaskApprovalOpenMode({
              gitProviderContext,
              requestedMode: undefined,
            })
          : "direct_merge");

      const payload = {
        taskId,
        pullRequestDraftMode,
        title,
        body,
        errorMessage: openErrorMessage,
        workspaceIdentity: requestWorkspace,
      };
      const early =
        activeWorkspace && task && gitProviderContext === null && options?.mode === undefined
          ? earlyTaskApproval(queryClient, activeWorkspace, task)
          : null;

      continuationRef.current = options?.onCommitted;
      resetCloseChoice();
      if (early) dispatch({ type: "show_early", ...payload, ...early });
      else dispatch({ type: "open_loading", ...payload, mode: initialMode });

      void (async () => {
        let effectiveMode = initialMode;
        // The merge status read runs with the Git provider read.
        const mergeStatusRead =
          options?.mode === undefined
            ? queryClient.ensureQueryData(taskMergeStatusQueryOptions(requestWorkspace)).then(
                (snapshot) => ({ snapshot, error: null }),
                (error) => ({ snapshot: undefined, error: errorMessage(error) }),
              )
            : null;
        if (options?.mode !== "direct_merge") {
          try {
            const resolvedGitProviderContext = await loadGitProviderContext();
            effectiveMode = resolveTaskApprovalOpenMode({
              gitProviderContext: resolvedGitProviderContext,
              requestedMode: options?.mode,
            });
          } catch (error) {
            if (isApprovalRequestCurrent(requestVersion, requestWorkspace)) {
              showGitProviderContextLoadFailure(errorMessage(error), () =>
                openTaskApprovalRequest(taskId, options),
              );
            }
            effectiveMode = "direct_merge";
          }
        }
        if (mergeStatusRead) {
          const { snapshot, error } = await mergeStatusRead;
          // A merged task branch makes Close Task the first choice.
          if (error === null) {
            const mergeStatus = findTaskMergeStatus(snapshot, taskId);
            if (mergeStatus?.result.kind === "merged") effectiveMode = "close_task";
          } else if (isApprovalRequestCurrent(requestVersion, requestWorkspace)) {
            feedback.show("error", "Could not load merge status", { description: error });
          }
        }
        if (!isApprovalRequestCurrent(requestVersion, requestWorkspace)) {
          return;
        }
        if (!early && effectiveMode !== initialMode) {
          dispatch({ type: "set_mode", mode: effectiveMode });
        }

        try {
          const approvalContextResult = await loadTaskApprovalContextFromQuery(
            queryClient,
            requestWorkspace,
            taskId,
          );
          if (isApprovalRequestCurrent(requestVersion, requestWorkspace)) {
            if (approvalContextResult.outcome === "missing_worktree") {
              dispatch({
                type: "load_missing_worktree",
                taskId,
                mode: effectiveMode,
                pullRequestDraftMode,
                title,
                body,
                errorMessage: openErrorMessage,
                workspaceIdentity: requestWorkspace,
              });
            } else {
              const approvalContext = approvalContextResult.approvalContext;
              const loaded = { ...payload, mode: effectiveMode, approvalContext };
              dispatch(
                early
                  ? { type: "load_refreshed", ...loaded, earlyMode: early.mode }
                  : { type: "load_succeeded", ...loaded },
              );
            }
          }
        } catch (error) {
          // Close Task needs no approval context, so the modal stays open with the read error.
          if (isApprovalRequestCurrent(requestVersion, requestWorkspace)) {
            dispatch({
              type: "load_failed",
              taskId,
              mode: "close_task",
              pullRequestDraftMode,
              title,
              body,
              errorMessage: openErrorMessage,
              approvalContextError: errorMessage(error),
              workspaceIdentity: requestWorkspace,
            });
          }
        }
      })();
    },
    [
      activeWorkspace,
      feedback,
      isApprovalRequestCurrent,
      gitProviderContext,
      loadGitProviderContext,
      queryClient,
      resetCloseChoice,
      showGitProviderContextLoadFailure,
      tasks,
      workspaceIdentity,
    ],
  );
  const { taskGitConflictDialog, openGitConflictDialog } = useTaskApprovalGitConflictFlow({
    onResolveGitConflict,
    openTaskApproval,
    reset,
    workspace: activeWorkspace,
  });

  const confirm = useCallback((): void => {
    if (
      !isTaskApprovalOpen(state) ||
      !hasSameWorkspaceIdentity(workspaceIdentityRef.current, state.workspaceIdentity)
    ) {
      reset();
      return;
    }

    // The reads of the opening still run, so the form can show older data.
    if (state.isRefreshing) return;
    const submissionWorkspace = state.workspaceIdentity;
    const submissionVersion = approvalRequestVersionRef.current;
    const mode = resolveCurrentTaskApprovalMode(state.mode, gitProviderContext);
    const submissionState = mode === state.mode ? state : { ...state, mode };
    const submissionRoute = resolveTaskApprovalSubmissionRoute(
      submissionState,
      submissionWorkspace.workspaceId,
    );
    if (submissionRoute.kind === "ignore") {
      return;
    }

    const canSubmitPullRequest =
      gitProviderContextError === null &&
      gitProviderContext?.descriptor.capabilities.supportsPullRequests === true &&
      gitProviderContext.config.enabled &&
      gitProviderContext.health.available;
    if (submissionRoute.kind === "submit_pull_request" && !canSubmitPullRequest) {
      return;
    }

    if (
      submissionRoute.kind === "close_missing_worktree" ||
      submissionRoute.kind === "close_task"
    ) {
      if (removeWorktree === null) return;
      const { taskId } = submissionRoute.approval;
      const refusal = backgroundOperations.admissionError(submissionWorkspace, {
        kind: "task",
        taskId,
      });
      if (refusal) {
        dispatch({ type: "set_error", errorMessage: refusal });
        return;
      }
      const continuation = continuationRef.current;
      const result = closeTask(taskId, { removeWorktree });
      reset();
      void result
        .then(async (committed) => {
          if (hasSameWorkspaceIdentity(workspaceIdentityRef.current, submissionWorkspace)) {
            await continuation?.(committed);
          }
        })
        .catch(() => {
          // The background operation reports the command outcome.
        });
      return;
    }

    // A direct merge closes the task, so it waits for the cleanup choice. A pull request does not.
    if (submissionRoute.kind === "submit_direct_merge" && removeWorktree === null) return;
    const approvalState = submissionRoute.approval;
    void submitFlight.start(async () => {
      dispatch({ type: "start_submitting" });
      try {
        if (submissionRoute.kind === "submit_direct_merge" && removeWorktree !== null) {
          const directMergeResult = await submitDirectMergeApproval({
            approval: approvalState,
            queryClient,
            workspaceId: submissionWorkspace.workspaceId,
            removeWorktree,
          });
          if (!isApprovalRequestCurrent(submissionVersion, submissionWorkspace)) {
            return;
          }
          if (directMergeResult.outcome === "conflicts") {
            const continuation = continuationRef.current;
            reset();
            openGitConflictDialog(approvalState.taskId, directMergeResult.conflict, continuation);
            return;
          }

          if (directMergeResult.outcome === "task_closed") {
            await completeApproval(directMergeResult.committed);
            feedback.show("success", "Task approved", {
              description: directMergeResult.successDescription,
            });
            return;
          }

          dispatch({
            type: "enter_direct_merge_completion",
            approvalContext: directMergeResult.approvalContext,
          });
          return;
        }

        const pullRequestResult = await submitPullRequestApproval({
          host,
          approval: approvalState,
          workspaceId: submissionWorkspace.workspaceId,
          requestPullRequestGeneration,
        });
        if (!isApprovalRequestCurrent(submissionVersion, submissionWorkspace)) {
          return;
        }
        if (pullRequestResult.outcome === "generation_started") {
          reset();
          return;
        }
        if (pullRequestResult.outcome === "generation_cancelled") {
          dispatch({ type: "return_to_editable", errorMessage: null, errorOutcomeUnknown: false });
          return;
        }

        showPullRequestCreated(pullRequestResult.pullRequest);
        // A pull request leaves the task in review. The approval event runs when it merges.
        await completeApproval();
      } catch (error) {
        if (!isApprovalRequestCurrent(submissionVersion, submissionWorkspace)) {
          return;
        }
        const description = errorMessage(error);
        dispatch({
          type: "return_to_editable",
          errorMessage: description,
          errorOutcomeUnknown: isOutcomeUnknown(error),
        });
        feedback.show("error", "Could not approve task", {
          description,
        });
      }
    });
  }, [
    backgroundOperations,
    feedback,
    host,
    closeTask,
    gitProviderContext,
    gitProviderContextError,
    isApprovalRequestCurrent,
    queryClient,
    openGitConflictDialog,
    removeWorktree,
    requestPullRequestGeneration,
    reset,
    showPullRequestCreated,
    state,
    submitFlight,
    completeApproval,
  ]);

  const resetMissingWorktree = useCallback((): void => {
    if (
      !isTaskApprovalInteractive(state) ||
      state.stage !== "missing_worktree" ||
      !hasSameWorkspaceIdentity(workspaceIdentityRef.current, state.workspaceIdentity)
    ) {
      return;
    }

    const resetAction = openTask ? availableWorktreeResetAction(openTask) : null;
    if (resetAction === null) {
      feedback.show("error", "Could not reset worktree", {
        description: `Task ${state.taskId} has no action that resets its worktree. Close the task instead.`,
      });
      return;
    }
    if (openResetImplementation(state.taskId, resetAction.eventId)) {
      reset();
    }
  }, [feedback, openResetImplementation, openTask, reset, state]);

  const completeDirectMerge = useCallback((): void => {
    if (
      !isTaskApprovalReady(state) ||
      removeWorktree === null ||
      !hasSameWorkspaceIdentity(workspaceIdentityRef.current, state.workspaceIdentity)
    ) {
      return;
    }

    const approvalState = state;
    const submissionWorkspace = approvalState.workspaceIdentity;
    const submissionVersion = approvalRequestVersionRef.current;
    void submitFlight.start(async () => {
      dispatch({ type: "set_error", errorMessage: null });
      dispatch({ type: "start_submitting" });
      try {
        const result = await completeDirectMergeApproval({
          approval: approvalState,
          queryClient,
          workspaceId: submissionWorkspace.workspaceId,
          removeWorktree,
        });
        if (!isApprovalRequestCurrent(submissionVersion, submissionWorkspace)) {
          return;
        }
        await completeApproval(result.committed);
        feedback.show("success", "Task moved to Done", {
          description: result.successDescription,
        });
      } catch (error) {
        if (!isApprovalRequestCurrent(submissionVersion, submissionWorkspace)) {
          return;
        }
        const description = errorMessage(error);
        dispatch({
          type: "return_to_editable",
          errorMessage: description,
          errorOutcomeUnknown: isOutcomeUnknown(error),
        });
        feedback.show("error", "Could not finish merge", {
          description,
        });
      }
    });
  }, [
    feedback,
    isApprovalRequestCurrent,
    queryClient,
    removeWorktree,
    state,
    submitFlight,
    completeApproval,
  ]);

  if (!isTaskApprovalOpen(state)) {
    return {
      taskApprovalModal: null,
      taskGitConflictDialog,
      openTaskApproval,
    };
  }

  const taskApprovalModal = buildTaskApprovalModalModel({
    completeDirectMerge,
    confirm,
    dispatch,
    reset,
    resetMissingWorktree,
    state,
    taskTitle: openTask?.title ?? "",
    taskRunnerId: openTask?.runnerId ?? null,
    pullRequestRoleLabel: openTask ? pullRequestRoleLabel(openTask.taskWorkflow) : null,
    worktreeResetLabel: openTask ? (availableWorktreeResetAction(openTask)?.label ?? null) : null,
    removeWorktree,
    onRemoveWorktreeChange: (nextRemoveWorktree: boolean) => {
      dispatch({ type: "set_error", errorMessage: null });
      closeChoice.onRemoveWorktreeChange(nextRemoveWorktree);
    },
    gitProviderContext,
    gitProviderContextError,
  });

  return {
    taskApprovalModal,
    taskGitConflictDialog,
    openTaskApproval,
  };
}
