import type { RepoActions, TaskWorktreeRestoreSource } from "@openducktor/contracts";
import type { Effect, Result } from "effect";
import type { HostError } from "../effect/host-errors";
import type { GitPortError, OwnedTrackingRef } from "./git-port";

/** Operation tag for target-branch fetch failures reported by worktree start operations. */
export const WORKTREE_TARGET_FETCH_OPERATION = "worktreeStart.fetchTarget" as const;

/** A read whose failure the server raises later, at the step that needs the value. */
export type ReadOutcome<Value> = Result.Result<Value, GitPortError>;

/** The existence of one reference, as the runner read it. */
export type ReferenceRead = { reference: string; exists: ReadOutcome<boolean> };

/** The local and remote branch refs and the remote names, which a new branch name must avoid. */
export type BranchRefNames = { refs: string[]; remotes: string[] };

/** The facts of a task worktree start. */
type TaskWorktreeInspection = {
  canonicalRepoPath: string;
  isGitRepository: boolean;
  /** Null when the repository is no Git repository. */
  worktree: ReadOutcome<
    | {
        exists: true;
        /** The check that the existing folder is a registered worktree of the repository. */
        checkout: ReadOutcome<void>;
      }
    | {
        exists: false;
        /** The outcome of the remote fetch that preceded the ref reads. */
        fetch?: ReadOutcome<void> | undefined;
        references: ReferenceRead[];
        branchRefs: ReadOutcome<BranchRefNames>;
      }
  > | null;
};

/**
 * A new task worktree that a preparation set up. The server rolls it back with `rollbackTask` when
 * the start fails later.
 */
export type TaskWorktreeSetup = {
  ownedTrackingRef: OwnedTrackingRef | null;
  /** The terminals of the worktree actions, which a rollback stops first. */
  terminalIds: string[];
};

/** A new task worktree to roll back, as its preparation set it up. */
type TaskWorktreeRollback = TaskWorktreeSetup & {
  workspaceId: string;
  taskId: string;
  repoPath: string;
  branch: string;
};

/** The task worktree of a session start, as the runner resolved it. */
export type TaskSessionTarget = { worktreePath: string; worktreeExists: boolean };

/** The facts of the repository of a new Workspace Session. */
type WorkspaceRepositoryInspection = {
  repoPath: string;
  isGitRepository: boolean;
  /** Null without a start point to check, or when the repository is no Git repository. */
  startPointExists: boolean | null;
  /** The failure of the remote fetch that preceded the start point check, if any. */
  fetchFailure?: HostError | null | undefined;
  /** The folder of the new worktree. Null for another location or after a failed check. */
  worktree: { dirName: string; workingDirectory: string; gatePath: string } | null;
};

/** The facts of a new Workspace Session worktree, which the runner reads under its gate. */
type WorkspaceWorktreeInspection = {
  exists: boolean;
  /** Null when the folder exists or the launch names its branch without the naming refs. */
  branchRefs: ReadOutcome<BranchRefNames> | null;
};

/**
 * A new Workspace Session worktree that a preparation set up. The server rolls it back with
 * `rollbackWorkspace` when the start fails later.
 */
export type WorkspaceWorktreeSetup = {
  canonicalPath: string;
  ownedTrackingRef: OwnedTrackingRef | null;
  /** The terminals of the worktree actions, which a rollback stops first. */
  terminalIds: string[];
};

/**
 * How a Workspace Session rollback cleans up: `all_owned` tries each cleanup step, and
 * `until_failure` stops at the first step that fails.
 */
export type WorkspaceWorktreeCleanup = "all_owned" | "until_failure";

/** A new Workspace Session worktree to roll back, as its preparation set it up. */
type WorkspaceWorktreeRollback = Pick<
  WorkspaceWorktreeSetup,
  "ownedTrackingRef" | "terminalIds"
> & {
  workspaceId: string;
  repoPath: string;
  workingDirectory: string;
  branch: string;
  createBranch: boolean;
  cleanup: WorkspaceWorktreeCleanup;
  /** The failure of the start, which the error of a failed cleanup tells first. */
  startFailure: string;
};

/** A removed Workspace Session worktree that a preparation restored. */
export type RestoredWorktreeSetup = {
  /** The terminals of the worktree actions, which a rollback stops first. */
  terminalIds: string[];
};

/** The restore of the removed worktree of a Workspace Session. */
type WorkspaceWorktreeRestore = {
  repoPath: string;
  /** The branch that a failed restore must not delete: the default target branch. */
  protectedBranch: string;
  workingDirectory: string;
  branch: string;
};

/**
 * The coarse worktree start operations of a runner. Each method runs the machine steps of one
 * start phase in one runner operation. The server keeps the decisions that need its data. A
 * preparation reports its startup steps to the startup of the caller. When a preparation fails or
 * its caller is interrupted, it rolls back what it set up before it ends.
 */
export type WorktreeStartPort = {
  /** Resolves the task worktree of a task. */
  resolveTaskWorktree(input: {
    workspaceId: string;
    taskId: string;
  }): Effect.Effect<string, HostError>;
  /**
   * Resolves the task worktree of a session start and tells whether it exists. With a target
   * folder, it fails unless the folder is the task worktree.
   */
  resolveTaskTarget(input: {
    workspaceId: string;
    taskId: string;
    role: string;
    targetWorkingDirectory: string | null;
  }): Effect.Effect<TaskSessionTarget, HostError>;
  /**
   * Reads the repository and the task worktree of a start. In a Git repository, it first fails
   * unless the target folder is the task worktree.
   */
  inspectTask(input: {
    repoPath: string;
    workspaceId: string;
    taskId: string;
    /** The role of the session, which the error of another target folder names. */
    role: string;
    targetWorkingDirectory: string | null;
    /** The start point references of a new worktree, in the order that the start checks them. */
    references: readonly string[];
    /** The remote to fetch before checking `references` for a missing worktree. */
    fetchRemote?: string | null | undefined;
  }): Effect.Effect<TaskWorktreeInspection, HostError>;
  /**
   * Creates the worktree folder, the worktree on a new branch, its claim, its upstream, and its
   * copied files, then runs the worktree-creation actions and waits for the actions that the agent
   * waits for.
   */
  prepareTask(input: {
    restoreFrom?: TaskWorktreeRestoreSource["kind"] | undefined;
    workspaceId: string;
    taskId: string;
    repoPath: string;
    branch: string;
    startPoint: string;
    upstreamRemote: string | null;
    copyPaths: readonly string[];
    actions: RepoActions;
    environment?: Record<string, string> | undefined;
  }): Effect.Effect<TaskWorktreeSetup, HostError>;
  /** Stops the action terminals of a prepared task worktree, then removes it and its branch. */
  rollbackTask(input: TaskWorktreeRollback): Effect.Effect<void, HostError>;
  inspectWorkspaceRepository(input: {
    workspaceId: string;
    repoPath: string;
    newWorktree: {
      startPoint: string | null;
      /** The remote to fetch before checking `startPoint`. */
      fetchRemote?: string | null | undefined;
      /** Null to choose a free folder name from the session ID. */
      dirName: string | null;
      sessionId: string;
    } | null;
  }): Effect.Effect<WorkspaceRepositoryInspection, HostError>;
  inspectWorkspaceWorktree(input: {
    repoPath: string;
    workingDirectory: string;
    /** The branch that the launch checks before naming, or null when the naming model names it. */
    plannedBranch: { branch: string; createBranch: boolean } | null;
    readBranchRefs: boolean;
  }): Effect.Effect<WorkspaceWorktreeInspection, HostError>;
  /**
   * Checks a named branch, then creates the worktree, its upstream, and its copied files, reads its
   * canonical folder, and runs the worktree-creation actions.
   */
  prepareWorkspace(input: {
    workspaceId: string;
    sessionId: string;
    repoPath: string;
    workingDirectory: string;
    branch: string;
    createBranch: boolean;
    startPoint: string | null;
    upstreamRemote: string | null;
    copyPaths: readonly string[];
    /** Checks the branch name first, for a branch that the naming model wrote. */
    checkBranch: boolean;
    actions: RepoActions;
    environment?: Record<string, string> | undefined;
    cleanup: WorkspaceWorktreeCleanup;
  }): Effect.Effect<WorkspaceWorktreeSetup, HostError>;
  /** Stops the action terminals of a prepared Workspace Session worktree, then removes it. */
  rollbackWorkspace(input: WorkspaceWorktreeRollback): Effect.Effect<void, HostError>;
  /**
   * Checks the folder, the branch, and the target branch of a removed Workspace Session worktree,
   * creates it again from the target branch, copies the configured files, runs the
   * worktree-creation actions, and checks the restored worktree.
   */
  restoreWorkspace(
    input: WorkspaceWorktreeRestore & {
      workspaceId: string;
      sessionId: string;
      startPoint: string;
      /** The remote to fetch before checking `startPoint`. */
      fetchRemote?: string | null | undefined;
      /** The target branch as the user names it, for the error of a missing target branch. */
      targetBranchName: string;
      copyPaths: readonly string[];
      actions: RepoActions;
      environment?: Record<string, string> | undefined;
    },
  ): Effect.Effect<RestoredWorktreeSetup, HostError>;
  /** Stops the action terminals of a restored worktree, then removes it and its branch again. */
  rollbackRestoredWorkspace(
    input: WorkspaceWorktreeRestore & RestoredWorktreeSetup & { startFailure: string },
  ): Effect.Effect<void, HostError>;
};
