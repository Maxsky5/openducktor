import type { TaskCleanupWorktrees } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { targetBranchName } from "../../../domain/task";
import { HostDependencyError } from "../../../effect/host-errors";
import type { TaskCleanupPort } from "../../../ports/task-cleanup-port";
import type { TaskRecord } from "../../../ports/task-repository-ports";
import type { TaskWorktreeOwnerReader } from "../../../ports/task-worktree-owner-port";
import {
  addBackgroundStepDetail,
  backgroundStep,
  CurrentBackgroundOperation,
  updateBackgroundOperation,
} from "../../operation-progress/background-operation-progress";
import type { CleanupConfig } from "../../workspaces/shared-setting-needs";
import { outsideMutationGate } from "../task-mutation-gates";
import type { TaskTerminalCleanupPort } from "../task-service";
import type { TaskSessionLifecycleCoordinator } from "../worktrees/task-session-lifecycle-coordinator";
import type { DeletedTaskBranch } from "./task-branch-ownership";
import { requireRemovableTaskBranches } from "./task-branch-tips";
import { runTaskRuntimeCleanup } from "./task-cleanup-support";
import type { TaskCleanupOperation, TaskCleanupProgressState } from "./task-cleanup-progress";
import {
  acquireRemovableWorktrees,
  type OwnerCheckedWorktreePaths,
} from "./task-worktree-owner-guard";

/** The targets of a task cleanup, after the owner check under their lifecycle lock. */
type TaskCleanupTargets = {
  /** The canonical repository path. */
  repoPath: string;
  worktreePaths: OwnerCheckedWorktreePaths;
  branchNames: string[];
};

/** What a cleanup removes, with what the removal needs on the runner. */
type TaskCleanupRemoval = {
  targets: TaskCleanupTargets;
  /** The commands that run in each existing worktree right before its removal. */
  beforeWorktreeRemoval: readonly string[];
  environment?: Record<string, string>;
  /** False makes a worktree with uncommitted changes fail the cleanup. */
  force: boolean;
};

/** The cleanup of one task. A cleanup without `removal` only stops the task terminals. */
export type TaskCleanupPlan = {
  workspaceId: string;
  taskId: string;
  removal: TaskCleanupRemoval | null;
};

export type TaskCleanupPlanPorts = {
  taskCleanup: Pick<TaskCleanupPort, "inspect">;
  lifecycle: Pick<TaskSessionLifecycleCoordinator, "acquireWorktreeLifecycle">;
  worktreeOwners: TaskWorktreeOwnerReader | undefined;
};

/**
 * Plans the cleanup of one task. The runner of the checkout reads the worktrees and the local
 * branches of the task in one operation. Then the plan takes the lifecycle of those worktrees for
 * the rest of the scope, checks their owners, and checks that no kept worktree has a task branch
 * checked out. Each caller runs after a confirmation that shows these owners.
 */
export const planTaskCleanup = (
  { taskCleanup, lifecycle, worktreeOwners }: TaskCleanupPlanPorts,
  input: {
    repoConfig: CleanupConfig;
    /** The checkout folder of the workspace. The runner canonicalizes it. */
    checkoutRepoPath: string;
    task: Pick<TaskRecord, "id" | "targetBranch">;
    worktrees: TaskCleanupWorktrees;
    /** Completes "Cannot <operationLabel> task <taskId>". */
    operationLabel: string;
    /** The label of a branch failure. Defaults to `operationLabel`. */
    branchOperationLabel?: string;
    /** False makes a worktree with uncommitted changes fail the cleanup. Defaults to true. */
    force?: boolean;
  },
) =>
  Effect.gen(function* () {
    const { repoConfig, task, worktrees } = input;
    const { workspaceId } = repoConfig;
    // The runner resolves the task worktree of the task in its managed worktree base.
    const inspection = yield* taskCleanup.inspect({
      workspaceId,
      taskId: task.id,
      checkoutRepoPath: input.checkoutRepoPath,
      worktrees,
      branchPrefix: repoConfig.branchPrefix,
      targetBranch: targetBranchName(task, repoConfig.defaultTargetBranch),
    });
    const { repoPath } = inspection;
    const worktreePaths = yield* acquireRemovableWorktrees(
      { lifecycle, worktreeOwners },
      {
        workspaceId,
        repoPath,
        taskId: task.id,
        operationLabel: input.operationLabel,
        lockedPaths: inspection.worktreePaths,
        confirmed: true,
      },
    );
    const branchNames = yield* requireRemovableTaskBranches(
      inspection.relatedBranches,
      inspection.worktreePaths,
      {
        repoPath,
        taskId: task.id,
        operationLabel: input.branchOperationLabel ?? input.operationLabel,
      },
    );
    const plan: TaskCleanupPlan = {
      workspaceId,
      taskId: task.id,
      removal: {
        targets: { repoPath, worktreePaths, branchNames },
        beforeWorktreeRemoval: repoConfig.hooks.beforeWorktreeRemoval,
        environment: repoConfig.environment,
        force: input.force ?? true,
      },
    };
    return plan;
  });

/**
 * Stops the task terminals, then removes the worktrees and deletes the branches of the plan on the
 * runner of the checkout. It reports each removed worktree and deleted branch in the progress.
 */
export const runTaskCleanup = (
  ports: {
    taskCleanup: Pick<TaskCleanupPort, "removeWorktrees" | "deleteBranches">;
    terminalService: TaskTerminalCleanupPort | undefined;
  },
  {
    plan,
    progress,
    operation,
    onBranchDeleted,
  }: {
    plan: TaskCleanupPlan;
    progress: TaskCleanupProgressState;
    operation: TaskCleanupOperation;
    /**
     * Gets each deleted branch and its tip, so a caller can restore it. With it, Git deletes the
     * tip that it read and keeps the tracking settings of the branch.
     */
    onBranchDeleted?: ((branch: DeletedTaskBranch) => void) | undefined;
  },
) =>
  Effect.gen(function* () {
    const { terminalService, taskCleanup } = ports;
    if (!terminalService) {
      return yield* Effect.fail(
        new HostDependencyError({
          dependency: "TerminalService",
          operation,
          message: `Terminal service is required for ${operation}.`,
        }),
      );
    }
    const { workspaceId, removal } = plan;
    const worktreePaths = removal?.targets.worktreePaths ?? [];
    const branchNames = removal?.targets.branchNames ?? [];

    yield* updateBackgroundOperation((background) =>
      background.plan(
        [
          { id: "terminals", label: "Stop task terminals" },
          ...(worktreePaths.length > 0 ? [{ id: "worktrees", label: "Remove worktrees" }] : []),
          ...(branchNames.length > 0 ? [{ id: "branches", label: "Delete local branches" }] : []),
        ],
        "terminals",
      ),
    );
    yield* runTaskRuntimeCleanup({
      workspaceId,
      progress,
      taskIds: [plan.taskId],
      terminalService,
    });
    if (!removal) return;
    const { repoPath } = removal.targets;
    const background = yield* CurrentBackgroundOperation;

    if (worktreePaths.length > 0) {
      // The removal that Git finished, while the cleanup of its folder still runs.
      let gitRemovedPath: string | null = null;
      yield* backgroundStep(
        { id: "worktrees", label: "Remove worktrees" },
        taskCleanup
          .removeWorktrees(
            {
              workspaceId,
              repoPath,
              worktreePaths: [...worktreePaths],
              force: removal.force,
              beforeWorktreeRemoval: [...removal.beforeWorktreeRemoval],
              ...(removal.environment &&
                Object.keys(removal.environment).length > 0 && {
                  environment: removal.environment,
                }),
              operation,
            },
            {
              onGitRemoved: (worktreePath) => {
                gitRemovedPath = worktreePath;
              },
              onFinished: (worktreePath, removed) => {
                gitRemovedPath = null;
                if (!removed) return;
                progress.removedWorktrees.push(worktreePath);
                background?.addResource("worktrees", {
                  kind: "worktree",
                  value: worktreePath,
                  state: "removed",
                });
              },
            },
          )
          .pipe(
            Effect.tapError(() =>
              gitRemovedPath === null
                ? Effect.void
                : addBackgroundStepDetail(
                    "worktrees",
                    `Git removed the worktree at ${gitRemovedPath}, but some of its files remain.`,
                  ),
            ),
            outsideMutationGate,
          ),
        () => progress.removedWorktrees.length > 0 && {},
      );
    }

    if (branchNames.length > 0)
      yield* backgroundStep(
        { id: "branches", label: "Delete local branches" },
        taskCleanup.deleteBranches(
          { workspaceId, repoPath, branchNames, keepTips: onBranchDeleted !== undefined },
          ({ name, tip }) => {
            if (tip) onBranchDeleted?.(tip);
            progress.deletedBranches.push(name);
            background?.addResource("branches", { kind: "branch", value: name, state: "removed" });
          },
        ),
      );
  });
