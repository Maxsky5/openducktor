import type {
  TaskMergeStatusSnapshot,
  TaskStopImpact,
  TaskWorktreeCleanupImpact,
  TaskWorktreeOwners,
  TerminalListResponse,
} from "@openducktor/contracts";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { type QueryClient, QueryObserver } from "@tanstack/react-query";
import { agentSessionQueryKeys } from "../../queries/agent-sessions";
import { taskWorktreeQueryOptions } from "../../queries/build-runtime";
import { earlyDialogResult, startEarlyDialogRead } from "../../queries/early-dialog-read";
import { repositoryGitProviderContextQueryOptions } from "../../queries/git-provider-context";
import { taskApprovalContextQueryOptions } from "../../queries/task-approval";
import { taskMergeStatusQueryOptions } from "../../queries/task-merge-status";
import { taskStopImpactQueryOptions } from "../../queries/task-stop-impact";
import { taskWorktreeCleanupImpactQueryOptions } from "../../queries/task-worktree-cleanup-impact";
import { taskWorktreeOwnersQueryOptions } from "../../queries/task-worktree-owners";
import { terminalListByFilterQueryOptions } from "../../queries/terminals";
import type { TaskStopImpactState } from "../../queries/use-task-stop-impact";
import type { TaskWorktreeOwnersRead } from "../../queries/use-task-worktree-owners";
import type { ActiveWorkspace } from "../../types/session-slices";
import { taskRunnerId } from "../../workspaces/workspace-runner";
import { type TaskCleanupImpact, taskCleanupImpactOf } from "../details/use-task-cleanup-impact";
import type { CoreTaskAction } from "./core-task-actions";
import type { TaskConfirmAction } from "./task-confirm-actions";

/** A task action of a control: a workflow action, a core action, or Delete Task. */
export type TaskActionTarget =
  | { kind: "workflow"; action: string }
  | { kind: "core"; action: Pick<CoreTaskAction, "confirmation"> }
  | { kind: "delete" };

type DialogTask = Pick<TaskCard, "id" | "runnerId">;
type ConfirmPreview =
  | { operation: TaskConfirmAction }
  | { operation: "reset_implementation"; eventId: string };

/** Starts the reads of the dialog that a task action opens, before the user runs the action. */
export function startTaskDialogReads(
  queryClient: QueryClient,
  workspace: ActiveWorkspace,
  task: TaskCard,
  target: TaskActionTarget,
): void {
  if (target.kind === "delete")
    return startConfirmReads(queryClient, workspace, task, { operation: "delete" });
  if (target.kind === "core") {
    const { confirmation } = target.action;
    return confirmation === "close"
      ? startCloseReads(queryClient, workspace, task)
      : startConfirmReads(queryClient, workspace, task, { operation: confirmation });
  }
  const action = task.taskWorkflow.action(target.action);
  if (action.kind === "approval") {
    startApprovalReads(queryClient, workspace, task);
  } else if (action.kind === "event" && task.taskWorkflow.worktreeReset(action.eventId)) {
    const preview = { operation: "reset_implementation" as const, eventId: action.eventId };
    startConfirmReads(queryClient, workspace, task, preview);
  }
}

/** The reads that a reset or a deletion makes for each opening. */
const confirmReads = (workspace: ActiveWorkspace, task: DialogTask, preview: ConfirmPreview) => {
  const input = { workspaceId: workspace.workspaceId, taskIds: [task.id], preview };
  return {
    terminals: terminalReads(workspace, task),
    stop: taskStopImpactQueryOptions(input),
    owners: taskWorktreeOwnersQueryOptions(input),
  };
};

/** The reads that a close or an approval makes for each opening. */
const closeReads = (workspace: ActiveWorkspace, task: DialogTask) => {
  const { workspaceId } = workspace;
  const input = { workspaceId, taskIds: [task.id], preview: { operation: "close" as const } };
  return {
    cleanup: taskWorktreeCleanupImpactQueryOptions({ workspaceId, taskId: task.id }),
    terminals: terminalReads(workspace, task),
    stop: taskStopImpactQueryOptions(input),
    owners: taskWorktreeOwnersQueryOptions(input),
  };
};

const terminalReads = (workspace: ActiveWorkspace, task: DialogTask) =>
  terminalListByFilterQueryOptions({
    runnerId: taskRunnerId(task, workspace),
    filter: { kind: "task", workspaceId: workspace.workspaceId, taskId: task.id },
  });

function startConfirmReads(
  queryClient: QueryClient,
  workspace: ActiveWorkspace,
  task: DialogTask,
  preview: ConfirmPreview,
): void {
  const { terminals, stop, owners } = confirmReads(workspace, task, preview);
  startEarlyDialogRead(queryClient, terminals);
  startEarlyDialogRead(queryClient, stop);
  startEarlyDialogRead(queryClient, owners);
  if (currentWorktree(queryClient, workspace, task) === undefined)
    startEarlyDialogRead(queryClient, worktreeReads(workspace, task));
}

function startCloseReads(
  queryClient: QueryClient,
  workspace: ActiveWorkspace,
  task: DialogTask,
): void {
  const { cleanup, terminals, stop, owners } = closeReads(workspace, task);
  startEarlyDialogRead(queryClient, cleanup);
  startEarlyDialogRead(queryClient, terminals);
  startEarlyDialogRead(queryClient, stop);
  startEarlyDialogRead(queryClient, owners);
}

/**
 * A check of a configured Git provider can call the provider. The approval waits for that check
 * with its loader, so early reads help only a workspace without a provider.
 */
function startApprovalReads(
  queryClient: QueryClient,
  workspace: ActiveWorkspace,
  task: DialogTask,
): void {
  const provider = repositoryGitProviderContextQueryOptions(workspace);
  if (queryClient.getQueryData(provider.queryKey) !== null) return;
  startCloseReads(queryClient, workspace, task);
  startEarlyDialogRead(queryClient, taskApprovalContextQueryOptions(workspace, task.id));
  startEarlyDialogRead(queryClient, provider);
}

const worktreeReads = (workspace: ActiveWorkspace, task: DialogTask) =>
  taskWorktreeQueryOptions({ workspaceId: workspace.workspaceId, taskId: task.id });

/** The cached task worktree that an opening uses without a read, or undefined. */
const currentWorktree = (
  queryClient: QueryClient,
  workspace: ActiveWorkspace,
  task: DialogTask,
) => {
  const observer = new QueryObserver(queryClient, worktreeReads(workspace, task));
  const { data, isStale } = observer.getCurrentResult();
  return isStale ? undefined : data;
};

/** The early content of a reset or a deletion. Its reads count as running. */
export type EarlyConfirmReads = {
  cleanup: TaskCleanupImpact;
  stop: TaskStopImpactState;
  owners: TaskWorktreeOwnersRead;
};

export const earlyConfirmReads = (
  queryClient: QueryClient,
  workspace: ActiveWorkspace | null,
  task: DialogTask | null,
  preview: ConfirmPreview | null,
): EarlyConfirmReads | null => {
  if (!workspace || !task || !preview) return null;
  const reads = confirmReads(workspace, task, preview);
  const terminals = earlyDialogResult(queryClient, reads.terminals);
  const stop = earlyDialogResult(queryClient, reads.stop);
  const owners = earlyDialogResult(queryClient, reads.owners);
  // A cached null is a result: the task has no worktree.
  let worktree = currentWorktree(queryClient, workspace, task);
  if (worktree === undefined)
    worktree = earlyDialogResult(queryClient, worktreeReads(workspace, task));
  const sessions = queryClient.getQueryData(agentSessionQueryKeys.list(workspace, task.id));
  if (!terminals || !stop || !owners || worktree === undefined || !Array.isArray(sessions))
    return null;
  return {
    cleanup: {
      ...taskCleanupImpactOf(workspace.checkout?.repoPath ?? null, task.id, sessions, worktree, [
        terminals,
      ]),
      isLoadingImpact: true,
    },
    stop: stopImpactOf(stop),
    owners: ownersReadOf(owners),
  };
};

/** The results that the early content of a close or an approval needs. */
export type EarlyCloseReads = {
  cleanup: TaskWorktreeCleanupImpact;
  terminals: TerminalListResponse;
  stop: TaskStopImpactState;
  owners: TaskWorktreeOwnersRead;
  mergeStatus: TaskMergeStatusSnapshot;
};

export const earlyCloseReads = (
  queryClient: QueryClient,
  workspace: ActiveWorkspace | null,
  task: DialogTask,
): EarlyCloseReads | null => {
  if (!workspace) return null;
  const reads = closeReads(workspace, task);
  const cleanup = earlyDialogResult(queryClient, reads.cleanup);
  const terminals = earlyDialogResult(queryClient, reads.terminals);
  const stop = earlyDialogResult(queryClient, reads.stop);
  const owners = earlyDialogResult(queryClient, reads.owners);
  const mergeStatus = queryClient.getQueryData(taskMergeStatusQueryOptions(workspace).queryKey);
  if (!cleanup || !terminals || !stop || !owners || !mergeStatus) return null;
  return {
    cleanup,
    terminals,
    stop: stopImpactOf(stop),
    owners: ownersReadOf(owners),
    mergeStatus,
  };
};

const stopImpactOf = (impact: TaskStopImpact): TaskStopImpactState => ({
  stoppableSessionCount: impact.stoppableSessionCount,
  removedWorktreeCount: impact.removedWorktreeCount ?? null,
  leftoverFileCount: impact.leftoverFileCount ?? 0,
  isLoading: true,
  error: null,
  retry: noRetry,
});

const ownersReadOf = (read: TaskWorktreeOwners): TaskWorktreeOwnersRead => ({
  owners: read.owners,
  historyReadErrors: read.historyReadErrors,
  isLoading: true,
  error: null,
  retry: noRetry,
});

/** Early content has no failed read, so nothing shows its Retry. */
const noRetry = (): void => {};
