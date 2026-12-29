import { taskCleanupRunner } from "../worktrees/task-placement";
import { planBackgroundSteps } from "../../operation-progress/background-operation-progress";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { closeSettings } from "../../workspaces/shared-setting-needs";
import { Effect } from "effect";
import { HostDependencyError } from "../../../effect/host-errors";
import { requireDependencies } from "../support/required-task-dependencies";
import { requireTaskCloseDependencies } from "../support/task-cleanup-dependencies";
import {
  appendTaskCleanupProgress,
  createTaskCleanupProgressState,
  stopTaskSessionsWithProgress,
} from "../support/task-cleanup-progress";
import {
  planTaskCleanup,
  runTaskCleanup,
  type TaskCleanupPlan,
} from "../support/task-cleanup-plan";
import { completeTaskClosure } from "../support/task-closure";
import { coreTaskTransition, decideCoreTaskAction } from "../support/task-workflow-events";
import { enrichTask } from "../support/task-workflow-helpers";
import type { TaskService, TaskServiceUseCaseInput } from "../task-service";
import { requireCheckout } from "../../../domain/workspace-checkout";

export const createTaskCloseUseCase = ({
  gitPort,
  taskStore,
  taskCleanup,
  taskWorkflows,
  taskActivityGuard,
  settingsConfig,
  terminalService,
  workspaceSettingsService,
  worktreeOwners,
  taskSessionLifecycleCoordinator,
}: TaskServiceUseCaseInput): Pick<TaskService, "closeTask"> => ({
  closeTask(input) {
    return Effect.gen(function* () {
      const { workspaceId, taskId, removeWorktree } = input;
      yield* planBackgroundSteps(
        { id: "terminals", label: "Stop task terminals" },
        { id: "task-close", label: "Close task" },
      );
      const current = yield* taskStore.getTask(input);
      const workflow = taskWorkflows.forTask(current);
      const decision = yield* Effect.fromResult(decideCoreTaskAction("close", current));
      if (decision.kind === "unchanged") {
        return enrichTask(workflow, current);
      }

      const cleanupProgress = createTaskCleanupProgressState();
      const cleanup = Effect.gen(function* () {
        if (!taskCleanupRunner(current)) return;
        const dependencies = yield* requireDependencies(() =>
          requireTaskCloseDependencies(gitPort, settingsConfig, workspaceSettingsService),
        );
        const repoConfig = yield* requireShared(
          yield* dependencies.workspaceSettingsService.readRepoSettings(input),
          closeSettings(removeWorktree, current),
        );
        const { repoPath: checkoutRepoPath } = yield* requireCheckout(repoConfig);
        const currentMetadata = yield* taskStore.getTaskMetadata(input);
        const currentSessions = currentMetadata.agentSessions;
        const hasWorkflowSessions = currentSessions.length > 0;
        if (hasWorkflowSessions && !taskActivityGuard) {
          return yield* Effect.fail(
            new HostDependencyError({
              dependency: "taskActivityGuard",
              operation: "task_close",
              message:
                "task_close requires runtime session activity checks for tasks with spec, planner, build, or QA sessions.",
              details: { workspaceId, taskId },
            }),
          );
        }
        // A kept worktree keeps its branch, because the worktree has that branch checked out.
        const plan: TaskCleanupPlan = removeWorktree
          ? yield* planTaskCleanup(
              {
                taskCleanup,
                lifecycle: taskSessionLifecycleCoordinator,
                worktreeOwners,
              },
              {
                repoConfig,
                checkoutRepoPath,
                task: current,
                worktrees: {
                  kind: "close",
                  sessionDirectories: currentSessions.map((session) => session.workingDirectory),
                },
                operationLabel: "close",
              },
            )
          : { workspaceId, taskId, removal: null };
        if (hasWorkflowSessions && taskActivityGuard) {
          yield* stopTaskSessionsWithProgress(
            cleanupProgress,
            taskActivityGuard.cleanupTaskSessions({
              workspaceId: input.workspaceId,
              taskSessions: [
                {
                  taskId,
                  sessions: currentSessions,
                },
              ],
            }),
          );
        }
        yield* runTaskCleanup(
          { taskCleanup, terminalService },
          { plan, progress: cleanupProgress, operation: "task_close" },
        );
      });

      return yield* Effect.gen(function* () {
        const updated = yield* completeTaskClosure({
          workspaceId: input.workspaceId,
          cleanup,
          operation: "close task",
          taskId,
          taskActivityGuard,
          taskSessionLifecycleCoordinator,
          taskStore,
          decide: coreTaskTransition(taskWorkflows, "close"),
        });
        return enrichTask(workflow, updated);
      }).pipe(
        Effect.catch((error) =>
          Effect.fail(
            appendTaskCleanupProgress(error, {
              operation: "task_close",
              removedWorktrees: cleanupProgress.removedWorktrees,
              deletedBranches: cleanupProgress.deletedBranches,
              completedSteps: cleanupProgress.completedSteps,
            }),
          ),
        ),
      );
    }).pipe(Effect.scoped);
  },
});
