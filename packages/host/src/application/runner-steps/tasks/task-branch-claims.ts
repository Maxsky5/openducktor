import { Data, Effect } from "effect";
import {
  isPrefixTaskBranch,
  type DeletedTaskBranch,
} from "../../tasks/support/task-branch-ownership";
import type { GitPortError, MachineGitPort } from "../../../ports/git-port";
import type { RunnerTaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import type { TaskStoreError } from "../../../ports/task-repository-ports";

/**
 * A task owns the exact branches that its worktree setup created. Each change of a task branch
 * goes through this module, so Git and the branch claims of the runner store change together.
 */
type TaskBranchPorts<
  Git extends keyof MachineGitPort,
  Claims extends keyof RunnerTaskBranchClaimsPort,
> = {
  readonly gitPort: Pick<MachineGitPort, Git>;
  readonly branchClaims: Pick<RunnerTaskBranchClaimsPort, Claims>;
};

/** The ports that delete a task branch and drop its claim. */
export type TaskBranchDeletePorts = TaskBranchPorts<"deleteLocalBranch", "release">;

/** The repository of a task branch: Git uses the checkout folder, the claims use the workspace. */
export type TaskBranchScope = { readonly workspaceId: string; readonly repoPath: string };

type TaskScope = TaskBranchScope & { readonly taskId: string };

/** Records that a task owns a branch. A branch that already has a claim keeps it. */
export const claimTaskBranch = (
  branchClaims: Pick<RunnerTaskBranchClaimsPort, "claim">,
  { workspaceId, taskId }: TaskScope,
  branchName: string,
) => branchClaims.claim({ workspaceId, claims: [{ taskId, branchName }] });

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
  { gitPort, branchClaims }: TaskBranchPorts<"createWorktree", "claim">,
  scope: TaskScope,
  input: { readonly branch: string; readonly worktreePath: string; readonly startPoint: string },
) =>
  gitPort
    .createWorktree(scope.repoPath, input.worktreePath, input.branch, true, input.startPoint)
    .pipe(
      Effect.andThen(
        claimTaskBranch(branchClaims, scope, input.branch).pipe(
          Effect.mapError((cause) => new TaskBranchClaimError({ branchName: input.branch, cause })),
        ),
      ),
    );

/**
 * Deletes a task branch, then drops its claim, so a later branch of that name has no owner. A
 * failed delete keeps the claim.
 */
export const deleteTaskBranch = (
  { gitPort, branchClaims }: TaskBranchDeletePorts,
  { workspaceId, repoPath }: TaskBranchScope,
  branchName: string,
  { force }: { readonly force: boolean },
) =>
  gitPort
    .deleteLocalBranch(repoPath, branchName, force)
    .pipe(Effect.andThen(branchClaims.release({ workspaceId, branchNames: [branchName] })));

/**
 * Deletes a task branch in Git and keeps its claim. The caller drops the claims of the branches
 * that it deleted with one `RunnerTaskBranchClaimsPort.release` write, also after a later delete fails.
 *
 * `keepTip` deletes the exact tip that Git read, keeps the tracking settings of the branch, and
 * returns the tip, so `restoreTaskBranch` can restore the branch. Git then also refuses a branch
 * that a worktree has checked out. Without it, Git deletes the branch and its settings.
 */
export const deleteTaskBranchInGit = (
  gitPort: Pick<MachineGitPort, "deleteLocalBranch">,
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
  { gitPort, branchClaims }: TaskBranchPorts<"restoreDeletedBranch", "claim">,
  scope: TaskScope,
  branch: DeletedTaskBranch,
) =>
  gitPort
    .restoreDeletedBranch(scope.repoPath, branch)
    .pipe(Effect.andThen(claimTaskBranch(branchClaims, scope, branch.name)));

/**
 * Records that each task owns its local branches under the branch prefix. Call it before a change
 * of the prefix, so merge detection and cleanup keep finding those branches. A branch goes to the
 * first task in `taskIds` order whose ID it names.
 */
export const claimBranchesUnderPrefix = (
  { gitPort, branchClaims }: TaskBranchPorts<"listBranches", "claim">,
  {
    workspaceId,
    repoPath,
    taskIds,
    branchPrefix,
  }: TaskBranchScope & { readonly taskIds: readonly string[]; readonly branchPrefix: string },
) =>
  Effect.gen(function* () {
    if (taskIds.length === 0) return;
    const branches = yield* gitPort.listBranches(repoPath);
    const claims = branches.flatMap((branch) => {
      if (branch.isRemote) return [];
      const taskId = taskIds.find((id) => isPrefixTaskBranch(branchPrefix, id, branch.name));
      return taskId ? [{ taskId, branchName: branch.name }] : [];
    });
    if (claims.length > 0) yield* branchClaims.claim({ workspaceId, claims });
  });
