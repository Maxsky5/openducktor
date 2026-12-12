import { TASK_CLOSED_STATE } from "@openducktor/contracts";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { branchOwnershipSettings, cleanupSettings } from "../../workspaces/shared-setting-needs";
import { Effect } from "effect";
import { hasCheckableTaskBranch, localBranchName, targetBranchName } from "../../../domain/task";
import { HostValidationError } from "../../../effect/host-errors";
import { requireDependencies } from "../support/required-task-dependencies";
import {
  findTaskBranch,
  listLocalBranchTips,
  relatedTaskBranchTips,
  taskCheckout,
} from "../support/task-branch-tips";
import { requireTaskWorktreeDependencies } from "../support/task-cleanup-dependencies";
import { requireCheckout } from "../../../domain/workspace-checkout";
import {
  appendTaskCleanupProgress,
  createTaskCleanupProgressState,
} from "../support/task-cleanup-progress";
import { planTaskCleanup, runTaskCleanup } from "../support/task-cleanup-plan";
import { collectRemovedWorktrees } from "../support/task-removed-worktrees";
import type { TaskService, TaskServiceUseCaseInput } from "../task-service";
import { canonicalCheckoutPath } from "../support/canonical-checkout-path";

export const createTaskWorktreeUseCases = ({
  gitPort,
  taskStore,
  taskBranchClaims,
  taskWorkflows,
  taskActivityGuard,
  settingsConfig,
  terminalService,
  taskWorktreeService,
  taskCleanup,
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
          taskBranchClaims,
        ),
      );
      const { workspaceSettingsService: settings } = dependencies;
      const task = yield* taskStore.getTask(input);
      const [metadata, repoSettings] = yield* Effect.all(
        [taskStore.getTaskMetadata(input), settings.readRepoSettings(input)],
        { concurrency: "unbounded" },
      );
      const repoConfig = yield* requireShared(repoSettings, branchOwnershipSettings([task]));
      const effectiveRepoPath = yield* canonicalCheckoutPath(dependencies.gitPort, repoConfig);
      // Merge detection finds the task branch from the same canonical path, which the runner
      // resolves with the branch claims of the task in one operation.
      const { worktreePath, branchClaims } = yield* taskCleanup.readTaskCheckout({
        workspaceId: input.workspaceId,
        taskId: task.id,
      });
      const checkout = taskCheckout(
        worktreePath,
        { id: task.id, branchClaims },
        targetBranchName(task, repoConfig.defaultTargetBranch),
      );
      const taskWorktreePath = checkout.worktreePath;
      const relatedTips = relatedTaskBranchTips(
        yield* listLocalBranchTips(dependencies.gitPort, effectiveRepoPath),
        repoConfig.branchPrefix,
        checkout,
      );
      // Count the same worktrees that a close and a worktree removal remove.
      const removed = yield* collectRemovedWorktrees(
        { ...dependencies, taskCleanup },
        "remove_worktree",
        repoConfig,
        effectiveRepoPath,
        [
          {
            task,
            taskId: task.id,
            sessions: metadata.agentSessions,
            workflow: taskWorkflows.forTask(task),
          },
        ],
      );
      const existing = yield* Effect.forEach(
        removed.filter(({ exists }) => exists),
        ({ path }) =>
          dependencies.gitPort
            .getStatus(path)
            .pipe(Effect.map((statuses) => ({ path, changeCount: statuses.length }))),
        { concurrency: "unbounded" },
      );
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
    const { workspaceId, taskId } = input;
    return Effect.gen(function* () {
      const task = yield* taskStore.getTask(input);
      if (task.status !== TASK_CLOSED_STATE) {
        return yield* new HostValidationError({
          field: "taskId",
          message: `Task ${taskId} is not closed. Close the task to remove its worktree.`,
          details: { workspaceId, taskId },
        });
      }
      const dependencies = yield* requireDependencies(() =>
        requireTaskWorktreeDependencies(
          "task_worktree_remove",
          gitPort,
          settingsConfig,
          workspaceSettingsService,
          taskWorktreeService,
          taskBranchClaims,
        ),
      );
      const repoConfig = yield* requireShared(
        yield* dependencies.workspaceSettingsService.readRepoSettings(input),
        cleanupSettings([task]),
      );
      const { repoPath: checkoutRepoPath } = yield* requireCheckout(repoConfig);
      yield* taskSessionLifecycleCoordinator.acquireLifecycle(
        workspaceId,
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
      const plan = yield* planTaskCleanup(
        {
          taskCleanup,
          lifecycle: taskSessionLifecycleCoordinator,
          worktreeOwners,
        },
        {
          repoConfig,
          checkoutRepoPath,
          task,
          worktrees: {
            kind: "close",
            sessionDirectories: metadata.agentSessions.map((session) => session.workingDirectory),
          },
          operationLabel: "remove the worktree of",
        },
      );
      const progress = createTaskCleanupProgressState();
      yield* runTaskCleanup(
        { taskCleanup, terminalService },
        { plan, progress, operation: "task_worktree_remove" },
      ).pipe(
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
