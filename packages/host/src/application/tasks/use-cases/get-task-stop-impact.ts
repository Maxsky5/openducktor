import {
  type AgentSessionRecord,
  type TaskStopImpact,
  type TaskStopImpactRequest,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostDependencyError } from "../../../effect/host-errors";
import type { TaskActivityGuardPort } from "../../../ports/task-activity-guard-port";
import type { TaskCleanupPort } from "../../../ports/task-cleanup-port";
import { sessionsAt } from "../support/implementation-reset-targets";
import {
  collectRemovedWorktrees,
  countExistingWorktrees,
  type RemovedWorktreeTarget,
  previewResetSessions,
  readCleanupCheckout,
  sumLeftoverFiles,
  taskCleanupGroups,
} from "../support/task-removed-worktrees";
import type { CreateTaskServiceInput, TaskService } from "../task-service";

const countStoppableSessions = (
  taskCleanup: TaskCleanupPort,
  taskActivityGuard: TaskActivityGuardPort | undefined,
  input: TaskStopImpactRequest,
  workspaceId: string,
  targets: RemovedWorktreeTarget[],
) =>
  Effect.gen(function* () {
    const tasksWithSessions = targets.filter((target) => target.sessions.length > 0);
    const previewTasks: { taskId: string; sessions: AgentSessionRecord[] }[] = [];
    for (const target of tasksWithSessions) {
      const { taskId, sessions } = target;
      // Each stop path stops every session of the task, also of a role that its version dropped.
      let candidates = sessions;
      if (input.operation === "reset_implementation") {
        const { stoppedSessions } = yield* taskCleanup.readResetSessions(
          yield* previewResetSessions(workspaceId, input.eventId, target),
        );
        candidates = sessionsAt(sessions, stoppedSessions);
      }
      if (candidates.length === 0) {
        continue;
      }
      previewTasks.push({ taskId, sessions: candidates });
    }
    // Like the stop paths, do not require a guard when no sessions match.
    if (previewTasks.length === 0) {
      return 0;
    }
    if (!taskActivityGuard) {
      return yield* Effect.fail(
        new HostDependencyError({
          dependency: "taskActivityGuard",
          operation: "task_stop_impact_get",
          message:
            "task_stop_impact_get requires runtime session activity checks for tasks with agent sessions.",
          details: { workspaceId: input.workspaceId, taskId: tasksWithSessions[0]?.taskId },
        }),
      );
    }
    const { liveSessionCount } = yield* taskActivityGuard.countLiveSessions({
      workspaceId: input.workspaceId,
      taskSessions: previewTasks,
    });
    return liveSessionCount;
  });

export const createTaskStopImpactUseCase = ({
  gitPort,
  taskStore,
  taskWorkflows,
  onCheckout,
  taskActivityGuard,
  taskCleanup,
  settingsConfig,
  taskWorktreeService,
  workspaceSettingsService,
}: CreateTaskServiceInput): Pick<TaskService, "getTaskStopImpact"> => ({
  getTaskStopImpact(input: TaskStopImpactRequest) {
    return Effect.gen(function* () {
      const preview = (targets: RemovedWorktreeTarget[]) =>
        Effect.gen(function* () {
          const { repoConfig, repoPath } = yield* readCleanupCheckout(
            input,
            gitPort,
            settingsConfig,
            workspaceSettingsService,
          );
          const stoppableSessionCount = yield* countStoppableSessions(
            taskCleanup,
            taskActivityGuard,
            input,
            repoConfig.workspaceId,
            targets,
          );
          // A close can keep the task folder, so a folder that it cannot remove must not fail this
          // read.
          if (input.operation === "reset_implementation" || input.operation === "close")
            return { stoppableSessionCount, removed: [] };
          const removed = yield* collectRemovedWorktrees(
            { taskCleanup, taskWorktreeService },
            input.operation,
            repoConfig,
            repoPath,
            targets,
          );
          return { stoppableSessionCount, removed };
        });
      const groups = yield* taskCleanupGroups({ taskStore, taskWorkflows, onCheckout }, input);
      const total: TaskStopImpact = { stoppableSessionCount: 0 };
      if (input.operation !== "reset_implementation" && input.operation !== "close")
        total.removedWorktreeCount = 0;
      for (const { run, targets } of groups) {
        const { stoppableSessionCount, removed } = yield* run(preview(targets));
        total.stoppableSessionCount += stoppableSessionCount;
        if (total.removedWorktreeCount !== undefined)
          total.removedWorktreeCount += countExistingWorktrees(removed);
        const leftoverFileCount = sumLeftoverFiles(removed);
        if (leftoverFileCount !== undefined)
          total.leftoverFileCount = (total.leftoverFileCount ?? 0) + leftoverFileCount;
      }
      return total;
    });
  },
});
