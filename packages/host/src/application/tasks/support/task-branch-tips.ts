import { normalizePathForComparison } from "../../../domain/path-comparison";
import {
  LOCAL_BRANCH_REF_PREFIX,
  localBranchName,
  pickTaskBranch,
  targetBranchName,
  type TaskBranchMatch,
} from "../../../domain/task";
import type { GitPort, GitRefTip } from "../../../ports/git-port";
import type { RepoConfig } from "@openducktor/contracts";
import type { BranchOwnershipConfig } from "../../workspaces/shared-setting-needs";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import { managedWorktreeBaseForRepoConfig } from "../../git/managed-worktree-roots";
import { ownsTaskBranch } from "./task-branch-claims";
import type { TaskRecord, TaskStorePort } from "../../../ports/task-repository-ports";

/**
 * Lists every local branch of a repository with its worktree, in one Git call. A task branch can
 * have any name, so task operations filter this list with `relatedTaskBranchTips`.
 */
export const listLocalBranchTips = (gitPort: GitPort, repoPath: string) =>
  gitPort.listRefTips(repoPath, [LOCAL_BRANCH_REF_PREFIX]);

/**
 * The tips of a task: the branch that its canonical worktree has checked out, and the branches
 * under the task branch prefix that an earlier version named from the task ID.
 */
export const relatedTaskBranchTips = (
  tips: readonly GitRefTip[],
  branchPrefix: string,
  checkout: TaskCheckout,
): GitRefTip[] =>
  tips.filter((tip) =>
    ownsTaskBranch(branchPrefix, checkout, localBranchName(tip.ref), tip.worktreePath),
  );

/**
 * Finds the task branch in the related tips. `taskWorktreePath` must be canonical, because Git
 * reports the real path of each worktree.
 */
export const findTaskBranch = (
  relatedTips: readonly GitRefTip[],
  taskWorktreePath: string,
): TaskBranchMatch => {
  const worktree = normalizePathForComparison(taskWorktreePath);
  return pickTaskBranch(
    relatedTips.map((tip) => ({
      name: localBranchName(tip.ref),
      oid: tip.oid,
      checkedOutInTaskWorktree:
        tip.worktreePath !== null && normalizePathForComparison(tip.worktreePath) === worktree,
    })),
  );
};

/**
 * The checkout of a task: its canonical worktree, the name of its target branch, and the branches
 * that its worktree setup created.
 */
export type TaskCheckout = {
  taskId: string;
  worktreePath: string;
  /** The name of the target branch, or null when the target is unknown. */
  targetBranch: string | null;
  branchClaims: readonly string[];
};

/**
 * The checkout of a task under a managed worktree base. The base must be canonical, as from
 * `readCanonicalManagedWorktreeBase`, because Git reports the real path of each worktree.
 */
export const taskCheckout = (
  settingsConfig: Pick<SettingsConfigPort, "join">,
  canonicalWorktreeBase: string,
  task: { readonly id: string; readonly branchClaims: readonly string[] },
  targetBranch: string | null,
): TaskCheckout => ({
  taskId: task.id,
  worktreePath: settingsConfig.join(canonicalWorktreeBase, task.id),
  targetBranch,
  branchClaims: task.branchClaims,
});

/**
 * The managed worktree base as Git reports worktree paths. Git stores the real path of each
 * worktree, so a base under a symbolic link must resolve before a comparison.
 */
export const readCanonicalManagedWorktreeBase = (
  gitPort: GitPort,
  settingsConfig: SettingsConfigPort,
  repoConfig: Pick<RepoConfig, "workspaceId" | "worktreeBasePath">,
) =>
  Effect.gen(function* () {
    const base = managedWorktreeBaseForRepoConfig(settingsConfig, repoConfig);
    return (yield* settingsConfig.pathExists(base)) ? yield* gitPort.canonicalizePath(base) : base;
  });

/** The ports that read the checkout of a task. */
export type TaskCheckoutReaders = {
  gitPort: GitPort;
  settingsConfig: SettingsConfigPort;
  taskStore: Pick<TaskStorePort, "readTaskBranchClaims">;
};

/**
 * The checkout of a task: its canonical worktree, as Git reports worktree paths, the name of its
 * target branch, and the branches that its worktree setup created.
 */
export const readTaskCheckout = (
  { gitPort, settingsConfig, taskStore }: TaskCheckoutReaders,
  repoConfig: Pick<
    RepoConfig,
    "workspaceId" | "repoPath" | "worktreeBasePath" | "defaultTargetBranch"
  >,
  task: Pick<TaskRecord, "id" | "targetBranch">,
) =>
  Effect.gen(function* () {
    const base = yield* readCanonicalManagedWorktreeBase(gitPort, settingsConfig, repoConfig);
    const branchClaims = yield* taskStore.readTaskBranchClaims({
      workspaceId: repoConfig.workspaceId,
      repoPath: repoConfig.repoPath,
      taskId: task.id,
    });
    return taskCheckout(
      settingsConfig,
      base,
      { id: task.id, branchClaims },
      targetBranchName(task, repoConfig.defaultTargetBranch),
    );
  });
/**
 * Lists the local branches of a task that cleanup deletes: the branches under the task branch
 * prefix, and the branch of the task worktree. Fails when a worktree that the cleanup keeps has one
 * of them checked out: Git refuses to delete that branch, and the cleanup deletes branches only
 * after it removes the task worktrees.
 */
export const collectRelatedTaskBranches = (
  readers: TaskCheckoutReaders,
  repoConfig: BranchOwnershipConfig,
  repoPath: string,
  task: Pick<TaskRecord, "id" | "targetBranch">,
  removedWorktreePaths: string[],
  operationLabel: string,
) =>
  Effect.gen(function* () {
    const checkout = yield* readTaskCheckout(readers, repoConfig, task);
    const taskId = task.id;
    const branches = yield* readers.gitPort.listBranches(repoPath);
    const removedWorktrees = new Set(removedWorktreePaths.map(normalizePathForComparison));
    const names: string[] = [];
    for (const branch of branches) {
      if (
        branch.isRemote ||
        !ownsTaskBranch(repoConfig.branchPrefix, checkout, branch.name, branch.worktreePath ?? null)
      )
        continue;
      if (
        branch.worktreePath &&
        !removedWorktrees.has(normalizePathForComparison(branch.worktreePath))
      ) {
        return yield* Effect.fail(
          new HostValidationError({
            field: "taskId",
            message: `Cannot ${operationLabel} task ${taskId} because branch ${branch.name} is checked out in worktree ${branch.worktreePath}. Switch that worktree to another branch, then try again.`,
            details: { repoPath, taskId, branch: branch.name, worktreePath: branch.worktreePath },
          }),
        );
      }
      names.push(branch.name);
    }
    return names.sort();
  });
