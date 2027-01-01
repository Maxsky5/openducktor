import { taskCleanupRunner } from "../worktrees/task-placement";
import { TASK_CLOSED_STATE } from "@openducktor/contracts";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { branchOwnershipSettings, cleanupSettings } from "../../workspaces/shared-setting-needs";
import { Effect } from "effect";
import { localBranchName } from "../../../domain/git/branch-refs";
import { hasCheckableTaskBranch, targetBranchName } from "../../../domain/task";
import { HostValidationError } from "../../../effect/host-errors";
import {
  findTaskBranch,
  listLocalBranchTips,
  relatedTaskBranchTips,
} from "../support/task-branch-tips";
import { requireCheckout } from "../../../domain/workspace-checkout";
import {
  appendTaskCleanupProgress,
  createTaskCleanupProgressState,
} from "../support/task-cleanup-progress";
import { planTaskCleanup, runTaskCleanup } from "../support/task-cleanup-plan";
import {
  collectRemovedWorktrees,
  readExistingWorktreeChanges,
} from "../support/task-removed-worktrees";
import type { TaskService, TaskServiceUseCaseInput } from "../task-service";
import { canonicalCheckoutPath } from "../support/canonical-checkout-path";

export const createTaskWorktreeUseCases = (
  services: TaskServiceUseCaseInput,
): Pick<TaskService, "getTaskWorktreeCleanupImpact" | "removeTaskWorktree"> => ({
  getTaskWorktreeCleanupImpact(input) {
    const { taskStore, taskWorkflows, taskCleanup } = services;
    return Effect.gen(function* () {
      const task = yield* taskStore.getTask(input);
      if (!taskCleanupRunner(task))
        return {
          worktreePaths: [],
          branchNames: [],
          uncommittedFileCount: 0,
          mergeCandidate: false,
          branchOid: null,
        };
      const { gitPort, workspaceSettingsService } = services;
      const [metadata, repoSettings] = yield* Effect.all(
        [taskStore.getTaskMetadata(input), workspaceSettingsService.readRepoSettings(input)],
        { concurrency: "unbounded" },
      );
      const repoConfig = yield* requireShared(repoSettings, branchOwnershipSettings([task]));
      const effectiveRepoPath = yield* canonicalCheckoutPath(gitPort, repoConfig);
      // Merge detection finds the task branch from the same canonical path, which the runner
      // resolves with the branch claims of the task in one operation.
      const { worktreePath, branchClaims } = yield* taskCleanup.readTaskCheckout({
        workspaceId: input.workspaceId,
        taskId: task.id,
      });
      const relatedTips = relatedTaskBranchTips(
        yield* listLocalBranchTips(gitPort, effectiveRepoPath),
        repoConfig.branchPrefix,
        {
          taskId: task.id,
          branchClaims,
          worktreePath,
          targetBranch: targetBranchName(task, repoConfig.defaultTargetBranch),
        },
      );
      // Count the same worktrees that a close and a worktree removal remove.
      const removed = yield* collectRemovedWorktrees(
        { taskCleanup },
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
      const changes = yield* readExistingWorktreeChanges(gitPort, removed);
      const taskBranch = findTaskBranch(relatedTips, worktreePath);
      return {
        ...changes,
        branchNames: relatedTips.map((tip) => localBranchName(tip.ref)).sort(),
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
    const {
      taskStore,
      taskSessionLifecycleCoordinator,
      taskActivityGuard,
      taskCleanup,
      worktreeOwners,
      terminalService,
    } = services;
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
      if (!taskCleanupRunner(task)) return;
      const { workspaceSettingsService } = services;
      const repoConfig = yield* requireShared(
        yield* workspaceSettingsService.readRepoSettings(input),
        cleanupSettings([task]),
      );
      const { repoPath: checkoutRepoPath } = yield* requireCheckout(repoConfig);
      yield* taskSessionLifecycleCoordinator.acquireLifecycle(
        workspaceId,
        [taskId],
        "remove task worktree",
      );
      yield* taskActivityGuard.ensureNoUnresolvedHandoff({ workspaceId, taskId });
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
        Effect.mapError((error) =>
          appendTaskCleanupProgress(error, { operation: "task_worktree_remove", ...progress }),
        ),
      );
    }).pipe(Effect.scoped);
  },
});
