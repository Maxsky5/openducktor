import { TASK_CLOSED_STATE } from "@openducktor/contracts";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { closeSettings } from "../../workspaces/shared-setting-needs";
import { Effect } from "effect";
import { HostDependencyError, HostValidationError } from "../../../effect/host-errors";
import {
  requireDependencies,
  requireMergedTaskCleanupDependencies,
} from "../support/required-task-dependencies";
import { enrichTask } from "../support/task-workflow-helpers";
import { closeMergedTask } from "../support/close-merged-task";
import type { TaskServiceUseCaseInput, TaskServiceWithMutationProgress } from "../task-service";

export const createTaskCompleteDirectMergeUseCase = ({
  taskWorkflows,
  gitPort,
  taskGit,
  taskCleanup,
  taskStore,
  taskActivityGuard,
  settingsConfig,
  taskSessionLifecycleCoordinator,
  taskWorktreeService,
  terminalService,
  workspaceSettingsService,
  worktreeFiles,
  worktreeOwners,
  completionState,
}: TaskServiceUseCaseInput): Pick<TaskServiceWithMutationProgress, "completeDirectMerge"> => ({
  completeDirectMerge(input) {
    return Effect.gen(function* () {
      const { taskId } = input;
      const dependencies = {
        ...(yield* requireDependencies(() =>
          requireMergedTaskCleanupDependencies(
            {
              gitPort,
              settingsConfig,
              taskWorktreeService,
              terminalService,
              workspaceSettingsService,
              worktreeFiles,
            },
            "task_direct_merge_complete",
          ),
        )),
        taskGit,
        taskCleanup: taskCleanup,
      };
      const { workspaceId } = input;
      yield* taskSessionLifecycleCoordinator.acquireLifecycle(
        workspaceId,
        [taskId],
        "complete direct merge",
      );
      const current = yield* taskStore.getTask({ workspaceId, taskId });
      const metadata = yield* taskStore.getTaskMetadata({ workspaceId, taskId });
      const merge = metadata.directMerge;
      if (!merge)
        return yield* new HostValidationError({
          field: "taskId",
          message: `Task ${taskId} does not have a locally applied direct merge to complete.`,
          details: { workspaceId, taskId },
        });
      const state = completionState.ensure({ workspaceId, taskId });
      const workflow = taskWorkflows.forTask(current);
      // A completed publication closes the task. A closed task stays closed.
      if (current.status === TASK_CLOSED_STATE) {
        delete state.observation.failure;
        state.observation.taskClosed = true;
        state.observation.phase = "settled";
        yield* completionState.publish(state);
        return enrichTask(workflow, current);
      }
      if (taskActivityGuard) {
        yield* taskActivityGuard.ensureNoUnresolvedHandoff({
          workspaceId: input.workspaceId,
          taskId,
        });
      }
      if (metadata.agentSessions.length) {
        if (!taskActivityGuard)
          return yield* new HostDependencyError({
            dependency: "taskActivityGuard",
            operation: "complete direct merge",
            message:
              "Task activity guard is required to check sessions before completing direct merge.",
          });
        const { liveSessionCount } = yield* taskActivityGuard.countLiveSessions({
          workspaceId,
          taskSessions: [{ taskId, sessions: metadata.agentSessions }],
        });
        if (liveSessionCount)
          return yield* new HostValidationError({
            field: "taskId",
            message: `Stop all running sessions for task ${taskId} before completing direct merge.`,
            details: { workspaceId, taskId },
          });
      }
      const repoConfig = yield* requireShared(
        yield* dependencies.workspaceSettingsService.readRepoSettings({ workspaceId }),
        closeSettings(input.removeWorktree, merge),
      );
      return yield* closeMergedTask(
        {
          ...dependencies,
          taskStore,
          completionState,
          taskActivityGuard,
          taskSessionLifecycleCoordinator,
          worktreeOwners,
          workflow,
          taskWorkflows,
        },
        input,
        repoConfig,
        merge,
        current,
        state,
        "complete-direct-merge",
      );
    }).pipe(Effect.scoped);
  },
});
