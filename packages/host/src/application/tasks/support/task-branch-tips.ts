import { normalizePathForComparison } from "../../../domain/path-comparison";
import {
  LOCAL_BRANCH_REF_PREFIX,
  localBranchName,
  pickTaskBranch,
  type TaskBranchMatch,
} from "../../../domain/task";
import type { GitPort, GitRefTip, MachineGitPort } from "../../../ports/git-port";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import { ownsTaskBranch } from "./task-branch-ownership";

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
 * The checkout of a task with its task worktree. The worktree path must be in the canonical
 * worktree base, as from `canonicalWorktreeBase`, because Git reports the real path of each
 * worktree.
 */
export const taskCheckout = (
  worktreePath: string,
  task: { readonly id: string; readonly branchClaims: readonly string[] },
  targetBranch: string | null,
): TaskCheckout => ({
  taskId: task.id,
  worktreePath,
  targetBranch,
  branchClaims: task.branchClaims,
});

/** A local branch that a task owns, with the worktree that has it checked out. */
type RelatedTaskBranch = { name: string; worktreePath: string | null };

/**
 * The names of the related task branches that a cleanup deletes, in name order. Fails when a
 * worktree that the cleanup keeps has one of them checked out: Git refuses to delete that branch,
 * and the cleanup deletes branches only after it removes the task worktrees.
 */
export const requireRemovableTaskBranches = (
  relatedBranches: readonly RelatedTaskBranch[],
  removedWorktreePaths: readonly string[],
  {
    repoPath,
    taskId,
    operationLabel,
  }: { repoPath: string; taskId: string; operationLabel: string },
) =>
  Effect.gen(function* () {
    const removedWorktrees = new Set(removedWorktreePaths.map(normalizePathForComparison));
    const names: string[] = [];
    for (const branch of relatedBranches) {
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

/**
 * Lists the local branches that a task owns, in Git order: the branches under the task branch
 * prefix, the claimed branches, and the branch of the task worktree.
 */
export const listRelatedTaskBranches = (
  gitPort: Pick<MachineGitPort, "listBranches">,
  repoPath: string,
  branchPrefix: string,
  checkout: TaskCheckout,
) =>
  gitPort
    .listBranches(repoPath)
    .pipe(
      Effect.map((branches) =>
        branches.flatMap((branch): RelatedTaskBranch[] =>
          !branch.isRemote &&
          ownsTaskBranch(branchPrefix, checkout, branch.name, branch.worktreePath ?? null)
            ? [{ name: branch.name, worktreePath: branch.worktreePath ?? null }]
            : [],
        ),
      ),
    );
