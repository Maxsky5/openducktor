import { TASK_CLOSED_STATE } from "@openducktor/contracts";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { branchOwnershipSettings, cleanupSettings } from "../../workspaces/shared-setting-needs";
import { Effect } from "effect";
import { hasCheckableTaskBranch, localBranchName } from "../../../domain/task";
import { HostValidationError } from "../../../effect/host-errors";
import { requireDependencies } from "../support/required-task-dependencies";
import {
  findTaskBranch,
  listLocalBranchTips,
  readTaskCheckout,
  relatedTaskBranchTips,
} from "../support/task-branch-tips";
import { requireTaskWorktreeDependencies } from "../support/task-cleanup-dependencies";
import {
  appendTaskCleanupProgress,
  createTaskCleanupProgressState,
} from "../support/task-cleanup-progress";
import { managedWorktreeBaseForRepoConfig } from "../../git/managed-worktree-roots";
import { runTaskLocalCleanup } from "../support/task-cleanup-support";
import {
  collectCloseWorktreePaths,
  collectTaskCleanupTargets,
} from "../support/task-close-cleanup";
import type { TaskService, TaskServiceUseCaseInput } from "../task-service";

export const createTaskWorktreeUseCases = ({
  gitPort,
  taskStore,
  taskWorkflows,
  taskActivityGuard,
  settingsConfig,
  systemCommands,
  terminalService,
  taskWorktreeService,
  worktreeFiles,
  workspaceSettingsService,
  worktreeOwners,
  taskSessionLifecycleCoordinator,
}: TaskServiceUseCaseInput): Pick<
  TaskService,
  "getTaskWorktreeCleanupImpact" | "removeTaskWorktree"
> => ({
  getTaskWorktreeCleanupImpact(input) {
    return Effect.gen(function* () {
      const dependencies = yield* requireDependencies(() =>
        requireTaskWorktreeDependencies(
          "task_worktree_cleanup_impact_get",
          gitPort,
          settingsConfig,
          workspaceSettingsService,
          taskWorktreeService,
        ),
      );
      const { workspaceSettingsService: settings } = dependencies;
      const task = yield* taskStore.getTask(input);
      const [metadata, repoSettings] = yield* Effect.all(
        [taskStore.getTaskMetadata(input), settings.readRepoSettings(input)],
        { concurrency: "unbounded" },
      );
      const repoConfig = yield* requireShared(repoSettings, branchOwnershipSettings([task]));
      const effectiveRepoPath = yield* dependencies.gitPort.canonicalizePath(repoConfig.repoPath);
      // Merge detection finds the task branch from the same canonical path.
      const checkout = yield* readTaskCheckout({ ...dependencies, taskStore }, repoConfig, task);
      const taskWorktreePath = checkout.worktreePath;
      const relatedTips = relatedTaskBranchTips(
        yield* listLocalBranchTips(dependencies.gitPort, effectiveRepoPath),
        repoConfig.branchPrefix,
        checkout,
      );
      // Count the same worktrees that a close and a worktree removal remove.
      const worktrees = yield* Effect.forEach(
        yield* collectCloseWorktreePaths(
          dependencies,
          effectiveRepoPath,
          task,
          metadata.agentSessions,
          input.workspaceId,
        ),
        (path) =>
          Effect.gen(function* () {
            if (!(yield* dependencies.settingsConfig.pathExists(path))) return null;
            return { path, changeCount: (yield* dependencies.gitPort.getStatus(path)).length };
          }),
        { concurrency: "unbounded" },
      );
      const existing = worktrees.filter((worktree) => worktree !== null);
      const worktreePaths = existing.map((worktree) => worktree.path);
      const uncommittedFileCount = existing.reduce(
        (sum, worktree) => sum + worktree.changeCount,
        0,
      );
      const taskBranch = findTaskBranch(relatedTips, taskWorktreePath);
      return {
        worktreePaths,
        branchNames: relatedTips.map((tip) => localBranchName(tip.ref)).sort(),
        uncommittedFileCount,
        mergeCandidate:
          taskWorkflows.forTask(task).detectsMerge(task.status) &&
          hasCheckableTaskBranch({
            taskBranch,
            hasPendingDirectMerge: metadata.directMerge !== undefined,
          }),
        branchOid: taskBranch.kind === "found" ? taskBranch.oid : null,
      };
    });
  },

  removeTaskWorktree(input) {
    const { repoPath, taskId } = input;
    return Effect.gen(function* () {
      const task = yield* taskStore.getTask(input);
      if (task.status !== TASK_CLOSED_STATE) {
        return yield* new HostValidationError({
          field: "taskId",
          message: `Task ${taskId} is not closed. Close the task to remove its worktree.`,
          details: { repoPath, taskId },
        });
      }
      const dependencies = yield* requireDependencies(() =>
        requireTaskWorktreeDependencies(
          "task_worktree_remove",
          gitPort,
          settingsConfig,
          workspaceSettingsService,
          taskWorktreeService,
        ),
      );
      const repoConfig = yield* requireShared(
        yield* dependencies.workspaceSettingsService.readRepoSettings(input),
        cleanupSettings([task]),
      );
      const effectiveRepoPath = yield* dependencies.gitPort.canonicalizePath(repoConfig.repoPath);
      yield* taskSessionLifecycleCoordinator.acquireLifecycle(
        effectiveRepoPath,
        [taskId],
        "remove task worktree",
      );
      if (taskActivityGuard) {
        yield* taskActivityGuard.ensureNoUnresolvedHandoff({
          workspaceId: input.workspaceId,
          taskId,
        });
      }
      const metadata = yield* taskStore.getTaskMetadata(input);
      const { worktreePaths, branchNames } = yield* collectTaskCleanupTargets({
        workspaceId: input.workspaceId,
        dependencies,
        lifecycle: taskSessionLifecycleCoordinator,
        worktreeOwners,
        repoPath: effectiveRepoPath,
        repoConfig,
        task,
        sessions: metadata.agentSessions,
        operationLabel: "remove the worktree of",
        taskStore,
      });
      const progress = createTaskCleanupProgressState();
      yield* runTaskLocalCleanup({
        taskStore,
        beforeWorktreeRemoval: {
          commands: repoConfig.hooks.beforeWorktreeRemoval,
          systemCommands,
        },
        workspaceId: input.workspaceId,
        branchNames,
        gitPort: dependencies.gitPort,
        managedWorktreeBasePath: managedWorktreeBaseForRepoConfig(
          dependencies.settingsConfig,
          repoConfig,
        ),
        progress,
        repoPath: effectiveRepoPath,
        settingsConfig: dependencies.settingsConfig,
        taskIds: [taskId],
        terminalService,
        worktreeCleanupOperation: "task_worktree_remove",
        worktreeFiles,
        worktreePaths,
      }).pipe(
        Effect.catch((error) =>
          Effect.fail(
            appendTaskCleanupProgress(error, {
              operation: "task_worktree_remove",
              removedWorktrees: progress.removedWorktrees,
              deletedBranches: progress.deletedBranches,
              completedSteps: progress.completedSteps,
            }),
          ),
        ),
      );
    }).pipe(Effect.scoped);
  },
});
