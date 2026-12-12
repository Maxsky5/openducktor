import { Effect } from "effect";
import type { CleanupConfig } from "../../workspaces/shared-setting-needs";
import type { DeletedTaskBranch } from "./task-branch-ownership";
import type { TaskActivityGuardPort } from "../../../ports/task-activity-guard-port";
import type { TaskCleanupPort } from "../../../ports/task-cleanup-port";
import type { TaskRecord, TaskStorePort } from "../../../ports/task-repository-ports";
import type { TaskSessionLifecycleCoordinator } from "../worktrees/task-session-lifecycle-coordinator";
import type { requireMergedTaskCleanupDependencies } from "./required-task-dependencies";
import { createTaskCleanupProgressState } from "./task-cleanup-progress";
import { planTaskCleanup, runTaskCleanup } from "./task-cleanup-plan";
import type { TaskWorktreeOwnerReader } from "../../../ports/task-worktree-owner-port";
import { cleanupKeptTaskWorktree, releaseMergedTaskSessions } from "./task-worktree-cleanup";

/** What a confirmed merge close does with the task worktree and its local branches. */
export type WorktreeCleanup = {
  remove: boolean;
  /** Remove the worktree even when it has uncommitted changes. The user must confirm them. */
  force: boolean;
};

/**
 * The cleanup of a merge close that the user confirmed. The confirmation shows the cleanup impact,
 * so this cleanup removes the same targets as a manual close: the task worktree, the saved session
 * worktrees, and every related local branch.
 */
export const cleanupConfirmedMergeClose = ({
  dependencies,
  taskStore,
  lifecycle,
  repoPath,
  workspaceId,
  task,
  worktreeCleanup,
  onBranchDeleted,
  repoConfig,
}: {
  dependencies: ReturnType<typeof requireMergedTaskCleanupDependencies> & {
    taskActivityGuard?: TaskActivityGuardPort | undefined;
    worktreeOwners: TaskWorktreeOwnerReader | undefined;
    taskCleanup: TaskCleanupPort;
  };
  taskStore: Pick<TaskStorePort, "getTaskMetadata">;
  lifecycle: Pick<TaskSessionLifecycleCoordinator, "acquireWorktreeLifecycle">;
  /** The checkout folder of the workspace. */
  repoPath: string;
  workspaceId: string;
  task: TaskRecord;
  worktreeCleanup: WorktreeCleanup;
  onBranchDeleted?: ((branch: DeletedTaskBranch) => void) | undefined;
  /**
   * The settings that the caller read before its first change, with the cleanup settings when the
   * close removes the worktree.
   */
  repoConfig: CleanupConfig;
}) =>
  Effect.gen(function* () {
    if (!worktreeCleanup.remove) {
      return yield* cleanupKeptTaskWorktree(dependencies, taskStore, task.id, workspaceId);
    }
    const progress = createTaskCleanupProgressState();
    const metadata = yield* taskStore.getTaskMetadata({ workspaceId, taskId: task.id });
    const plan = yield* planTaskCleanup(
      {
        taskCleanup: dependencies.taskCleanup,
        lifecycle,
        worktreeOwners: dependencies.worktreeOwners,
      },
      {
        repoConfig,
        checkoutRepoPath: repoPath,
        task,
        worktrees: {
          kind: "close",
          sessionDirectories: metadata.agentSessions.map((session) => session.workingDirectory),
        },
        operationLabel: "close",
        force: worktreeCleanup.force,
      },
    );
    // The worktree lifecycle is held, so no runtime read restores a released session.
    yield* releaseMergedTaskSessions(dependencies, taskStore, task.id, workspaceId);
    yield* runTaskCleanup(dependencies, {
      plan,
      progress,
      operation: "task_close",
      onBranchDeleted,
    });
  });
