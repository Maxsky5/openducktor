import type { AgentSessionRecord } from "@openducktor/contracts";
import type { ResetSessionsRequest } from "@openducktor/contracts/runner-link";
import type { TaskWorkflow } from "@openducktor/workflows";
import { Effect } from "effect";
import { HostDependencyError, HostValidationError } from "../../../effect/host-errors";
import type { TaskActivityGuardPort } from "../../../ports/task-activity-guard-port";
import {
  appendTaskCleanupProgress,
  stopTaskSessionsWithProgress,
  type TaskCleanupProgressState,
} from "./task-cleanup-progress";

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

type ImplementationResetActivity = {
  taskActivityGuard: TaskActivityGuardPort | undefined;
  workspaceId: string;
  taskId: string;
  sessions: AgentSessionRecord[];
};

export const requireImplementationResetActivityGuard = (activity: ImplementationResetActivity) => {
  if (activity.sessions.length === 0 || activity.taskActivityGuard) {
    return Effect.succeed(activity.taskActivityGuard);
  }
  return Effect.fail(
    new HostDependencyError({
      dependency: "taskActivityGuard",
      operation: "worktree_reset",
      message:
        "worktree.reset requires runtime session activity checks for task sessions that may use the canonical worktree.",
      details: { workspaceId: activity.workspaceId, taskId: activity.taskId },
    }),
  );
};

export const cleanupImplementationResetActivity = (
  activity: ImplementationResetActivity,
  progress: TaskCleanupProgressState,
) =>
  Effect.gen(function* () {
    const activityGuard = yield* requireImplementationResetActivityGuard(activity);
    if (!activityGuard) {
      return;
    }
    yield* stopTaskSessionsWithProgress(
      progress,
      activityGuard.cleanupTaskSessions({
        workspaceId: activity.workspaceId,
        taskSessions: [{ taskId: activity.taskId, sessions: activity.sessions }],
      }),
    );
  });
