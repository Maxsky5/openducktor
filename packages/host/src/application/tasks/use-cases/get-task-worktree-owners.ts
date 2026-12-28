import { emptyWorktreeOwners } from "@openducktor/core";
import type { TaskWorktreeOwnersRequest } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  collectRemovedWorktreePaths,
  type RemovedWorktreeTarget,
  previewResetSessions,
  readCleanupCheckout,
  taskCleanupGroups,
} from "../support/task-removed-worktrees";
import { readTaskWorktreeOwners } from "../support/task-worktree-owner-guard";
import type { CreateTaskServiceInput, TaskService } from "../task-service";

/**
 * Reads the others that need a worktree that a task action removes, for its confirmation. The
 * paths are the paths that the action removes. A Claude chat whose native history uses a worktree
 * only warns, so a failed read of that history only warns too.
 */
export const createTaskWorktreeOwnersUseCase = ({
  gitPort,
  taskStore,
  taskWorkflows,
  onCheckout,
  taskCleanup,
  settingsConfig,
  taskWorktreeService,
  workspaceSettingsService,
  worktreeOwners,
}: CreateTaskServiceInput): Pick<TaskService, "getTaskWorktreeOwners"> => ({
  getTaskWorktreeOwners(input: TaskWorktreeOwnersRequest) {
    return Effect.gen(function* () {
      const preview = (targets: RemovedWorktreeTarget[]) =>
        Effect.gen(function* () {
          const { repoConfig, repoPath } = yield* readCleanupCheckout(
            input,
            gitPort,
            settingsConfig,
            workspaceSettingsService,
          );
          const worktreePaths =
            input.operation === "reset_implementation"
              ? (yield* taskCleanup.previewRemovedWorktrees({
                  workspaceId: input.workspaceId,
                  repoPath,
                  removal: {
                    kind: "reset_implementation",
                    tasks: yield* Effect.forEach(targets, (target) =>
                      previewResetSessions(input.workspaceId, input.eventId, target),
                    ),
                  },
                })).map(({ path }) => path)
              : yield* collectRemovedWorktreePaths(
                  { taskCleanup, taskWorktreeService },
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
      const groups = yield* taskCleanupGroups({ taskStore, taskWorkflows, onCheckout }, input);
      const owners = emptyWorktreeOwners();
      const historyReadErrors: string[] = [];
      for (const { run, targets } of groups) {
        const result = yield* run(preview(targets));
        owners.tasks.push(...result.owners.tasks);
        owners.checkoutWorkspaces.push(...result.owners.checkoutWorkspaces);
        owners.chats.push(...result.owners.chats);
        owners.historyChats.push(...result.owners.historyChats);
        historyReadErrors.push(...result.historyReadErrors);
      }
      return { owners, historyReadErrors };
    });
  },
});
