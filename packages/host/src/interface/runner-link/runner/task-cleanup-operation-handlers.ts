import type { TASK_CLEANUP_OPERATIONS } from "@openducktor/contracts/runner-link";
import type { OperationHandlers } from "../runner-link-operations";
import type { TaskCleanupPort } from "../../../ports/task-cleanup-port";

/** Runs the task cleanup operations of the server with the task cleanup of the runner. */
export const createTaskCleanupOperationHandlers = (
  cleanup: TaskCleanupPort,
): OperationHandlers<typeof TASK_CLEANUP_OPERATIONS> => ({
  "taskCleanup.readTaskWorktree": (input) => cleanup.readTaskWorktree(input),
  "taskCleanup.readTaskWorktrees": (input) => cleanup.readTaskWorktrees(input),
  "taskCleanup.readTaskCheckout": (input) => cleanup.readTaskCheckout(input),
  "taskCleanup.inspect": (input) => cleanup.inspect(input),
  "taskCleanup.inspectImplementationReset": (input) => cleanup.inspectImplementationReset(input),
  "taskCleanup.readResetSessions": (input) => cleanup.readResetSessions(input),
  "taskCleanup.previewRemovedWorktrees": (input) => cleanup.previewRemovedWorktrees(input),
  "taskCleanup.removeWorktrees": (input, _signal, emit) =>
    cleanup.removeWorktrees(input, {
      onGitRemoved: (worktreePath) => emit?.({ kind: "gitRemoved", worktreePath }),
      onFinished: (worktreePath, removed) => emit?.({ kind: "finished", worktreePath, removed }),
    }),
  "taskCleanup.restoreTaskWorktree": (input) => cleanup.restoreTaskWorktree(input),
  "taskCleanup.deleteBranches": (input, _signal, emit) =>
    cleanup.deleteBranches(input, (branch) => emit?.(branch)),
  "taskCleanup.restoreBranches": (input) => cleanup.restoreBranches(input),
  "taskCleanup.findMergedCloseTarget": (input) => cleanup.findMergedCloseTarget(input),
  "taskCleanup.removeMergedCloseState": (input) => cleanup.removeMergedCloseState(input),
  "taskCleanup.resolveOwnerPaths": (input) => cleanup.resolveOwnerPaths(input),
});
