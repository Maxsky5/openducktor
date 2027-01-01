import { Data, Effect } from "effect";
import { errorMessage } from "../../../effect/host-errors";
import type { GitPortError, MachineGitPort, OwnedTrackingRef } from "../../../ports/git-port";
import type { TaskStoreError } from "../../../ports/task-repository-ports";
import {
  deleteTaskBranch,
  deleteTaskBranchInGit,
  type TaskBranchDeletePorts,
  type TaskBranchScope,
} from "./task-branch-claims";
import type { WorktreeKeptForRunningActionsError } from "../../actions/worktree-action-runner";
import {
  removeWorktreeAndFilesystemPath,
  type RemoveWorktreeAndFilesystemPathDependencies,
} from "../../git/worktree-removal";

/** A rollback of a failed task start that could not undo everything. */
export type TaskStartRollbackError = TaskWorktreeRollbackError | WorktreeKeptForRunningActionsError;

type TaskWorktreeRollbackStepError =
  | GitPortError
  | TaskStoreError
  | Effect.Error<ReturnType<typeof removeWorktreeAndFilesystemPath>>;

/** A rollback of a new task worktree could not undo every step. */
export class TaskWorktreeRollbackError extends Data.TaggedError("TaskWorktreeRollbackError")<{
  readonly worktreePath: string;
  readonly branch: string;
  readonly message: string;
  readonly cause: readonly TaskWorktreeRollbackStepError[];
}> {}

export type BranchRollback = "keep" | "delete" | "deleteAndRelease";

/** Undoes a new task worktree. Each step runs, also after an earlier step fails. */
export const rollbackFailedTaskWorktree = (
  dependencies: RemoveWorktreeAndFilesystemPathDependencies &
    TaskBranchDeletePorts & { gitPort: Pick<MachineGitPort, "deleteOwnedReference"> },
  scope: TaskBranchScope,
  worktreePath: string,
  branch: string,
  ownedTrackingRef: OwnedTrackingRef | null,
  managedWorktreeBasePath: string,
  branchRollback: BranchRollback = "deleteAndRelease",
): Effect.Effect<void, TaskWorktreeRollbackError> =>
  Effect.gen(function* () {
    const { repoPath } = scope;
    const steps: Array<{
      description: string;
      run: Effect.Effect<unknown, TaskWorktreeRollbackStepError>;
    }> = [
      ...(ownedTrackingRef
        ? [
            {
              description: `delete created upstream tracking ref ${ownedTrackingRef.ref}`,
              run: dependencies.gitPort.deleteOwnedReference(repoPath, ownedTrackingRef),
            },
          ]
        : []),
      {
        description: `remove worktree ${worktreePath}`,
        run: removeWorktreeAndFilesystemPath(dependencies, {
          repoPath,
          worktreePath,
          force: true,
          managedWorktreeBasePath,
          missingOutsideManagedRootPathPolicy: "fail",
        }),
      },
    ];
    if (branchRollback !== "keep") {
      steps.push({
        description: `delete branch ${branch}`,
        run:
          branchRollback === "delete"
            ? deleteTaskBranchInGit(dependencies.gitPort, repoPath, branch, {
                force: true,
                keepTip: false,
              })
            : deleteTaskBranch(dependencies, scope, branch, { force: true }),
      });
    }
    const [, failures] = yield* Effect.partition(steps, ({ description, run }) =>
      run.pipe(Effect.mapError((cause) => ({ description, cause }))),
    );
    if (failures.length > 0) {
      return yield* new TaskWorktreeRollbackError({
        worktreePath,
        branch,
        message: failures
          .map(({ description, cause }) => `Also failed to ${description}: ${errorMessage(cause)}`)
          .join("\n"),
        cause: failures.map(({ cause }) => cause),
      });
    }
  });
