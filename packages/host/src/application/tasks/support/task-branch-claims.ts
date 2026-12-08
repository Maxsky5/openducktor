import { Data, Effect } from "effect";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import { cleanTaskBranchPrefix } from "../../../domain/task";
import type { GitPort, GitPortError } from "../../../ports/git-port";
import type { TaskStoreError, TaskStorePort } from "../../../ports/task-repository-ports";

/**
 * A task owns the exact branches that its worktree setup created. Each change of a task branch
 * goes through this module, so Git and the claims of the task store change together.
 */
type TaskBranchPorts<Git extends keyof GitPort, Store extends keyof TaskStorePort> = {
  readonly gitPort: Pick<GitPort, Git>;
  readonly taskStore: Pick<TaskStorePort, Store>;
};

/** The ports that delete a task branch and drop its claim. */
export type TaskBranchDeletePorts = TaskBranchPorts<"deleteLocalBranch", "releaseTaskBranchClaims">;

/** The repository of a task branch. Git and the task store both use `repoPath`. */
export type TaskBranchScope = { readonly workspaceId: string; readonly repoPath: string };

type TaskScope = TaskBranchScope & { readonly taskId: string };

const claimTaskBranch = (
  taskStore: Pick<TaskStorePort, "claimTaskBranches">,
  { workspaceId, repoPath, taskId }: TaskScope,
  branchName: string,
) => taskStore.claimTaskBranches({ workspaceId, repoPath, claims: [{ taskId, branchName }] });

/**
 * The claim write of a task branch failed after Git applied its change. The caller can then undo
 * the Git change, such as a rollback that removes the new worktree.
 */
export class TaskBranchClaimError extends Data.TaggedError("TaskBranchClaimError")<{
  readonly branchName: string;
  readonly cause: TaskStoreError;
}> {}

/**
 * Creates a task worktree on a new branch, then records that the task owns the branch. A failed
 * claim fails with `TaskBranchClaimError`, because the worktree then exists.
 */
export const createTaskBranch = (
  { gitPort, taskStore }: TaskBranchPorts<"createWorktree", "claimTaskBranches">,
  scope: TaskScope,
  input: { readonly branch: string; readonly worktreePath: string; readonly startPoint: string },
) =>
  gitPort
    .createWorktree(scope.repoPath, input.worktreePath, input.branch, true, input.startPoint)
    .pipe(
      Effect.andThen(
        claimTaskBranch(taskStore, scope, input.branch).pipe(
          Effect.mapError((cause) => new TaskBranchClaimError({ branchName: input.branch, cause })),
        ),
      ),
    );

/**
 * Deletes a task branch, then drops its claim, so a later branch of that name has no owner. A
 * failed delete keeps the claim.
 */
export const deleteTaskBranch = (
  { gitPort, taskStore }: TaskBranchDeletePorts,
  { workspaceId, repoPath }: TaskBranchScope,
  branchName: string,
  { force }: { readonly force: boolean },
) =>
  gitPort
    .deleteLocalBranch(repoPath, branchName, force)
    .pipe(
      Effect.andThen(
        taskStore.releaseTaskBranchClaims({ workspaceId, repoPath, branchNames: [branchName] }),
      ),
    );

/** A deleted task branch and the tip that `restoreTaskBranch` restores. */
export type DeletedTaskBranch = { readonly name: string; readonly oid: string };

/**
 * Deletes a task branch in Git and keeps its claim. The caller drops the claims of the branches
 * that it deleted with one `releaseTaskBranchClaims` write, also after a later delete fails.
 *
 * `keepTip` deletes the exact tip that Git read, keeps the tracking settings of the branch, and
 * returns the tip, so `restoreTaskBranch` can restore the branch. Git then also refuses a branch
 * that a worktree has checked out. Without it, Git deletes the branch and its settings.
 */
export const deleteTaskBranchInGit = (
  gitPort: Pick<GitPort, "deleteLocalBranch">,
  repoPath: string,
  branchName: string,
  { force, keepTip }: { readonly force: boolean; readonly keepTip: boolean },
): Effect.Effect<DeletedTaskBranch | null, GitPortError> => {
  let tip: DeletedTaskBranch | null = null;
  const onDeleting = keepTip
    ? (branch: DeletedTaskBranch) => {
        tip = branch;
      }
    : undefined;
  return gitPort
    .deleteLocalBranch(repoPath, branchName, force, onDeleting)
    .pipe(Effect.map(() => tip));
};

/** Restores a deleted task branch at its tip, then records that the task owns it again. */
export const restoreTaskBranch = (
  { gitPort, taskStore }: TaskBranchPorts<"restoreDeletedBranch", "claimTaskBranches">,
  scope: TaskScope,
  branch: DeletedTaskBranch,
) =>
  gitPort
    .restoreDeletedBranch(scope.repoPath, branch)
    .pipe(Effect.andThen(claimTaskBranch(taskStore, scope, branch.name)));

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
const isPrefixTaskBranch = (branchPrefix: string, taskId: string, branchName: string): boolean => {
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

/**
 * Records that each task owns its local branches under the branch prefix. Call it before a change
 * of the prefix, so merge detection and cleanup keep finding those branches. A branch goes to the
 * first task in `listTaskIds` order whose ID it names.
 */
export const claimBranchesUnderPrefix = (
  { gitPort, taskStore }: TaskBranchPorts<"listBranches", "listTaskIds" | "claimTaskBranches">,
  scope: TaskBranchScope,
  branchPrefix: string,
) =>
  Effect.gen(function* () {
    const taskIds = yield* taskStore.listTaskIds(scope);
    if (taskIds.length === 0) return;
    const branches = yield* gitPort.listBranches(scope.repoPath);
    const claims = branches.flatMap((branch) => {
      if (branch.isRemote) return [];
      const taskId = taskIds.find((id) => isPrefixTaskBranch(branchPrefix, id, branch.name));
      return taskId ? [{ taskId, branchName: branch.name }] : [];
    });
    if (claims.length > 0) yield* taskStore.claimTaskBranches({ ...scope, claims });
  });
