import type {
  ImplementationReset,
  ImplementationResetRequest,
  MergedCloseRemoval,
  MergedCloseTarget,
  MergedCloseTargetRequest,
  RemovedWorktree,
  RemovedWorktreesRequest,
  ResetSessions,
  ResetSessionsRequest,
  TaskBranchDeletion,
  TaskBranchDeletionEvent,
  TaskBranchRestore,
  TaskCleanupInspection,
  TaskCheckoutRead,
  TaskCleanupInspectionRequest,
  TaskWorktreeRef,
  TaskWorktrees,
  TaskWorktreesRequest,
  TaskWorktreeRemoval,
  UnrestoredTaskBranch,
  WorktreeOwnerPaths,
  WorktreeOwnerPathsRequest,
} from "@openducktor/contracts/runner-link";
import type { TaskWorktreeSummary } from "@openducktor/contracts";
import type { Effect } from "effect";
import {
  HOST_ERRORS,
  HostInvariantError,
  HostOperationError,
  HostPathAccessError,
  HostValidationError,
  SettingsFileError,
  type ErrorOf,
} from "../effect/host-errors";
import { TaskAssetError } from "../effect/task-asset-error";

export const TASK_WORKTREE_READ_ERRORS = [
  HostInvariantError,
  HostOperationError,
  HostPathAccessError,
  HostValidationError,
  SettingsFileError,
] as const;
type TaskWorktreeReadError = ErrorOf<typeof TASK_WORKTREE_READ_ERRORS>;

export const TASK_CLEANUP_ERRORS = [...HOST_ERRORS, TaskAssetError] as const;
type TaskCleanupError = ErrorOf<typeof TASK_CLEANUP_ERRORS>;

/** Reads the task worktree on the machine of the checkout. */
export type TaskWorktreeReadPort = {
  /**
   * The folder of the task worktree when it exists, or null. The runner resolves the folder.
   * Fails when the task ID names more than one folder, when the folder is the repository root, or
   * when the workspace has no checkout.
   */
  readTaskWorktree(
    input: TaskWorktreeRef,
  ): Effect.Effect<TaskWorktreeSummary | null, TaskWorktreeReadError>;
};

/** Resolves the paths of a worktree owner read on the machine of the worktrees, in one call. */
export type WorktreeOwnerPathsPort = {
  resolveOwnerPaths(
    input: WorktreeOwnerPathsRequest,
  ): Effect.Effect<WorktreeOwnerPaths, TaskCleanupError>;
};

/** The progress of a worktree removal. */
type TaskWorktreeRemovalEvents = {
  /** Git removed the worktree. The cleanup of its folder follows. */
  onGitRemoved(worktreePath: string): void;
  /** The removal of the worktree ended. A missing worktree that the cleanup skipped is not removed. */
  onFinished(worktreePath: string, removed: boolean): void;
};

/**
 * The machine part of a task cleanup. Each method runs a sequence of Git calls and path checks on
 * the runner of the checkout in one call. The server keeps the task records, the owner decisions,
 * and the progress.
 */
export type TaskCleanupPort = TaskWorktreeReadPort &
  WorktreeOwnerPathsPort & {
    /**
     * Resolves the managed worktree base of a workspace and the task worktree of each task, with the
     * checkout records of the runner.
     */
    readTaskWorktrees(input: TaskWorktreesRequest): Effect.Effect<TaskWorktrees, TaskCleanupError>;
    /** Reads the task worktree of a task, as Git reports worktree paths, and its branch claims. */
    readTaskCheckout(input: TaskWorktreeRef): Effect.Effect<TaskCheckoutRead, TaskCleanupError>;
    /**
     * Reads the targets of a task cleanup: the canonical repository path, the validated worktrees,
     * and the local branches that the task owns, with the worktree that has each one checked out.
     */
    inspect(
      input: TaskCleanupInspectionRequest,
    ): Effect.Effect<TaskCleanupInspection, TaskCleanupError>;
    /**
     * Reads the targets of a Reset Implementation: the sessions that it stops, the worktrees of
     * the reset roles, and with `targets` the branches that it deletes and the task worktree that
     * it restores.
     */
    inspectImplementationReset(
      input: ImplementationResetRequest,
    ): Effect.Effect<ImplementationReset, TaskCleanupError>;
    /** Reads the sessions that a Reset Implementation stops, for its preview. */
    readResetSessions(input: ResetSessionsRequest): Effect.Effect<ResetSessions, TaskCleanupError>;
    /** Lists the worktrees that a Delete, a Reset Task, or a Close removes, for its preview. */
    previewRemovedWorktrees(
      input: RemovedWorktreesRequest,
    ): Effect.Effect<RemovedWorktree[], TaskCleanupError>;
    /**
     * Removes the worktrees in order. The before worktree removal commands run in each existing
     * worktree right before its removal. A failed removal stops the others.
     */
    removeWorktrees(
      input: TaskWorktreeRemoval,
      events: TaskWorktreeRemovalEvents,
    ): Effect.Effect<void, TaskCleanupError>;
    /**
     * Restores the task worktree that a Reset Implementation keeps to `reference`. True when the
     * worktree changed.
     */
    restoreTaskWorktree(input: {
      worktreePath: string;
      reference: string;
    }): Effect.Effect<boolean, TaskCleanupError>;
    /**
     * Deletes the task branches in order, then releases the claims of the deleted ones, also after
     * a failed delete. `keepTips` deletes the exact tip that Git read and reports it.
     */
    deleteBranches(
      input: TaskBranchDeletion,
      onDeleted: (branch: TaskBranchDeletionEvent) => void,
    ): Effect.Effect<void, TaskCleanupError>;
    /**
     * Restores each deleted task branch at its tip, then records that the task owns it again. A
     * failed restore does not stop the others. Returns the branches that stay deleted.
     */
    restoreBranches(
      input: TaskBranchRestore,
    ): Effect.Effect<UnrestoredTaskBranch[], TaskCleanupError>;
    /** Finds the worktree that a merged close removes, and tells whether the close removes it. */
    findMergedCloseTarget(
      input: MergedCloseTargetRequest,
    ): Effect.Effect<MergedCloseTarget, TaskCleanupError>;
    /** Removes the worktree of a merged close, then deletes the source branch and its claim. */
    removeMergedCloseState(input: MergedCloseRemoval): Effect.Effect<void, TaskCleanupError>;
  };
