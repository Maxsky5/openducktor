import { normalizePathForComparison } from "../../../domain/path-comparison";
import { cleanTaskBranchPrefix } from "../../../domain/task";

// The rules that tie a branch to a task. The server and the runner both read them. The runner
// changes the branches and their claims in `runner-steps/tasks/task-branch-claims.ts`.

/** A deleted task branch and the tip that `restoreTaskBranch` restores. */
export type DeletedTaskBranch = { readonly name: string; readonly oid: string };

/** A task and the facts that tie a branch to it. */
export type TaskBranchOwner = {
  readonly taskId: string;
  /** The branches that the worktree setup of the task created. */
  readonly branchClaims: readonly string[];
  /** The canonical task worktree, as Git reports worktree paths. */
  readonly worktreePath?: string;
  /** The name of the target branch, or null when the target is unknown. */
  readonly targetBranch?: string | null;
};

/**
 * Tells whether a branch is under the task branch prefix and names the task ID, such as `odt/task-1`
 * or `odt/task-1-login`.
 */
export const isPrefixTaskBranch = (
  branchPrefix: string,
  taskId: string,
  branchName: string,
): boolean => {
  const taskPrefix = `${cleanTaskBranchPrefix(branchPrefix)}/${taskId}`;
  return branchName === taskPrefix || branchName.startsWith(`${taskPrefix}-`);
};

/**
 * Tells whether a task owns a branch: one that its worktree setup created, one under the task
 * branch prefix that names the task ID, or one that its canonical worktree has checked out. The
 * target branch of the task is never a task branch, whatever its name, so merge detection never
 * takes it as the source and a cleanup never deletes it.
 */
export const ownsTaskBranch = (
  branchPrefix: string,
  owner: TaskBranchOwner,
  branchName: string,
  branchWorktreePath: string | null = null,
): boolean => {
  if (branchName === owner.targetBranch) return false;
  return (
    owner.branchClaims.includes(branchName) ||
    isPrefixTaskBranch(branchPrefix, owner.taskId, branchName) ||
    (owner.worktreePath !== undefined &&
      branchWorktreePath !== null &&
      normalizePathForComparison(branchWorktreePath) ===
        normalizePathForComparison(owner.worktreePath))
  );
};
