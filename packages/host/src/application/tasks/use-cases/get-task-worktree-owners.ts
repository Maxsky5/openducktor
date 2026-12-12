import type { TaskWorktreeOwnersRequest } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  implementationResetSessions,
  previewResetRoles,
} from "../support/implementation-reset-targets";
import {
  requireDependencies,
  requireTaskStopImpactDependencies,
} from "../support/required-task-dependencies";
import { collectRemovedWorktreePaths } from "../support/task-removed-worktrees";
import { readTaskWorktreeOwners } from "../support/task-worktree-owner-guard";
import type { CreateTaskServiceInput, TaskService } from "../task-service";
import { canonicalCheckoutPath } from "../support/canonical-checkout-path";

/**
 * Reads the others that need a worktree that a task action removes, for its confirmation. The
 * paths are the paths that the action removes. A Claude chat whose native history uses a worktree
 * only warns, so a failed read of that history only warns too.
 */
export const createTaskWorktreeOwnersUseCase = ({
  gitPort,
  taskStore,
  taskWorkflows,
  taskCleanup,
  settingsConfig,
  taskWorktreeService,
  workspaceSettingsService,
  worktreeOwners,
}: CreateTaskServiceInput): Pick<TaskService, "getTaskWorktreeOwners"> => ({
  getTaskWorktreeOwners(input: TaskWorktreeOwnersRequest) {
    return Effect.gen(function* () {
      const dependencies = {
        ...(yield* requireDependencies(() =>
          requireTaskStopImpactDependencies(gitPort, settingsConfig, workspaceSettingsService),
        )),
        taskCleanup,
      };
      // The preview reads recorded sessions and worktree paths, so it reads no shared setting.
      const repoConfig = yield* dependencies.workspaceSettingsService.getLocalRepoConfig(input);
      const repoPath = yield* canonicalCheckoutPath(dependencies.gitPort, repoConfig);
      const targets = yield* Effect.forEach([...new Set(input.taskIds)], (taskId) =>
        Effect.gen(function* () {
          const scope = { workspaceId: input.workspaceId, taskId };
          const task = yield* taskStore.getTask(scope);
          const metadata = yield* taskStore.getTaskMetadata(scope);
          return {
            task,
            taskId,
            sessions: metadata.agentSessions,
            workflow: taskWorkflows.forTask(task),
          };
        }),
      );
      const worktreePaths =
        input.operation === "reset_implementation"
          ? (yield* dependencies.taskCleanup.previewRemovedWorktrees({
              workspaceId: input.workspaceId,
              repoPath,
              removal: {
                kind: "reset_implementation",
                tasks: yield* Effect.forEach(targets, ({ taskId, sessions, workflow }) =>
                  Effect.gen(function* () {
                    const resetRoles = yield* previewResetRoles(workflow, taskId, input.eventId);
                    return implementationResetSessions(
                      input.workspaceId,
                      taskId,
                      resetRoles,
                      sessions,
                    );
                  }),
                ),
              },
            })).map(({ path }) => path)
          : yield* collectRemovedWorktreePaths(
              { ...dependencies, taskWorktreeService },
              input.operation,
              repoConfig,
              repoPath,
              targets,
            );
      return yield* readTaskWorktreeOwners(worktreeOwners, {
        workspaceId: input.workspaceId,
        repoPath,
        taskIds: targets.map(({ taskId }) => taskId),
        worktreePaths,
        history: "report",
      });
    });
  },
});
