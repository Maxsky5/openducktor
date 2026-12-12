import { Effect } from "effect";
import {
  TASK_CLEANUP_ERRORS,
  TASK_WORKTREE_READ_ERRORS,
  type TaskCleanupPort,
} from "../../../ports/task-cleanup-port";
import type { RunnerPort } from "../../../ports/runner-port";
import { runnerCaller } from "../link-caller";

/**
 * The task cleanup of the server. Each method calls one `taskCleanup.*` operation of the runner of
 * the checkout. The progress callbacks become operation events.
 */
export const createRemoteTaskCleanup = (runner: RunnerPort): TaskCleanupPort => {
  const call = runnerCaller(runner, TASK_CLEANUP_ERRORS);
  return {
    readTaskWorktree: (input) =>
      runnerCaller(runner, TASK_WORKTREE_READ_ERRORS)("taskCleanup.readTaskWorktree", input),
    resolveOwnerPaths: (input) => call("taskCleanup.resolveOwnerPaths", input),
    readTaskWorktrees: (input) => call("taskCleanup.readTaskWorktrees", input),
    readTaskCheckout: (input) => call("taskCleanup.readTaskCheckout", input),
    inspect: (input) => call("taskCleanup.inspect", input),
    inspectImplementationReset: (input) => call("taskCleanup.inspectImplementationReset", input),
    readResetSessions: (input) => call("taskCleanup.readResetSessions", input),
    previewRemovedWorktrees: (input) => call("taskCleanup.previewRemovedWorktrees", input),
    removeWorktrees: (input, events) =>
      call("taskCleanup.removeWorktrees", input, (removal) => {
        if (removal.kind === "gitRemoved") events.onGitRemoved(removal.worktreePath);
        else events.onFinished(removal.worktreePath, removal.removed);
      }).pipe(Effect.asVoid),
    restoreTaskWorktree: (input) => call("taskCleanup.restoreTaskWorktree", input),
    deleteBranches: (input, onDeleted) =>
      call("taskCleanup.deleteBranches", input, onDeleted).pipe(Effect.asVoid),
    restoreBranches: (input) => call("taskCleanup.restoreBranches", input),
    findMergedCloseTarget: (input) => call("taskCleanup.findMergedCloseTarget", input),
    removeMergedCloseState: (input) =>
      call("taskCleanup.removeMergedCloseState", input).pipe(Effect.asVoid),
  };
};
