import type { AgentSessionRecord } from "@openducktor/contracts";
import type { ResetSessionsRequest } from "@openducktor/contracts/runner-link";
import type { TaskWorkflow } from "@openducktor/workflows";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import { appendTaskCleanupProgress, type TaskCleanupProgressState } from "./task-cleanup-progress";

export const appendImplementationResetCleanupProgress = <E>(
  error: E,
  progress: TaskCleanupProgressState,
) =>
  appendTaskCleanupProgress(error, {
    operation: "worktree_reset",
    removedWorktrees: progress.removedWorktrees,
    deletedBranches: progress.deletedBranches,
    completedSteps: progress.completedSteps,
  });

/**
 * The roles whose sessions a Reset Implementation preview clears: the `worktree.reset` effect of
 * its event. An event without that effect is not a Reset Implementation.
 */
export const previewResetRoles = (workflow: TaskWorkflow, taskId: string, eventId: string) => {
  const reset = workflow.worktreeReset(eventId);
  return reset
    ? Effect.succeed(reset.clearsSessionsOf)
    : Effect.fail(
        new HostValidationError({
          field: "eventId",
          message: `Event ${eventId} of task ${taskId} has no worktree.reset effect, so it cannot preview a Reset Implementation. Reload the task and try again.`,
          details: { taskId, eventId },
        }),
      );
};

/**
 * The sessions of a Reset Implementation read. The reset and its previews send the same session
 * list, so the runner stops the same sessions that the previews count. The runner resolves the
 * task worktree of the task.
 */
export const implementationResetSessions = (
  workspaceId: string,
  taskId: string,
  /** The roles whose sessions the `worktree.reset` effect clears. */
  resetRoles: readonly string[],
  sessions: readonly AgentSessionRecord[],
): ResetSessionsRequest => ({
  workspaceId,
  taskId,
  resetRoles: [...resetRoles],
  sessions: sessions.map(({ role, workingDirectory }) => ({ role, workingDirectory })),
});

/** The sessions that the runner named by their index in the session list. */
export const sessionsAt = (
  sessions: readonly AgentSessionRecord[],
  indexes: readonly number[],
): AgentSessionRecord[] => {
  const picked = new Set(indexes);
  return sessions.filter((_session, index) => picked.has(index));
};
