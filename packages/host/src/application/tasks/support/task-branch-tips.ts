import { normalizePathForComparison } from "../../../domain/path-comparison";
import { LOCAL_BRANCH_REF_PREFIX, localBranchName } from "../../../domain/git/branch-refs";
import { pickTaskBranch, type TaskBranchMatch } from "../../../domain/task";
import type { GitPort, GitRefTip, MachineGitPort } from "../../../ports/git-port";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import { ownsTaskBranch, type TaskBranchOwner } from "./task-branch-ownership";

/**
 * The owner facts that select every branch of a task. Each one is required: without the target
 * branch, a cleanup could delete it, and without the worktree, a model-named branch is not found.
 */
type TaskCheckout = Required<TaskBranchOwner>;

/**
 * Lists every local branch of a repository with its worktree, in one Git call. A task branch can
 * have any name, so task operations filter this list with `relatedTaskBranchTips`.
 */
export const listLocalBranchTips = (gitPort: GitPort, repoPath: string) =>
  gitPort.listRefTips(repoPath, [LOCAL_BRANCH_REF_PREFIX]);

/** The tips of the branches that `ownsTaskBranch` gives to a task. */
export const relatedTaskBranchTips = (
  tips: readonly GitRefTip[],
  branchPrefix: string,
  owner: TaskCheckout,
): GitRefTip[] =>
  tips.filter((tip) =>
    ownsTaskBranch(branchPrefix, owner, localBranchName(tip.ref), tip.worktreePath),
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
  owner: TaskCheckout,
) =>
  gitPort
    .listBranches(repoPath)
    .pipe(
      Effect.map((branches) =>
        branches.flatMap((branch): RelatedTaskBranch[] =>
          !branch.isRemote &&
          ownsTaskBranch(branchPrefix, owner, branch.name, branch.worktreePath ?? null)
            ? [{ name: branch.name, worktreePath: branch.worktreePath ?? null }]
            : [],
        ),
      ),
    );
