import type { GitTargetBranch, TaskMergeStatus } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { GitPortError, GitRefTip } from "./git-port";
import type { TaskStoreError } from "./task-repository-ports";

/**
 * Whether a branch got a commit of its own after its creation. `unknown` means that the reflog ends
 * before the creation entry: Git maintenance expires old reflog entries, so an empty or a partial
 * reflog is a normal case. The result depends only on the branch and its tip, so a caller can keep
 * it while the tip stays.
 */
export type OwnCommit = "own" | "none" | "unknown";

/** The task branch and target tips of the last successful check. */
type CheckedTips = { branchOid: string; targetOid: string };

/** The own commit result of a branch, and the branch tip that it is for. */
export type KnownOwnCommit = { branchOid: string; kind: OwnCommit };

/** The merge status of one task, and the tips that its result is for. */
export type Entry = {
  status: TaskMergeStatus;
  checkedTips: CheckedTips | null;
  ownCommit: KnownOwnCommit | null;
};

/** A task that needs a Git check. */
export type PendingCheck = {
  status: TaskMergeStatus & { branch: string; targetBranch: GitTargetBranch };
  branchOid: string;
  /** The tips of the last check, when it was for the same branch and target. */
  lastTips: CheckedTips | null;
  /** The own commit result of the last check, when it was for the same branch tip. */
  ownCommit: OwnCommit | null;
};

/** The Git state of a workspace that a merge detection pass plans its checks with. */
type TaskMergeWorkspace = {
  /** The checkout folder as Git reports repository paths. */
  gitRepoPath: string;
  /** The task worktree of each task of the pass, as Git reports worktree paths. */
  taskWorktrees: { taskId: string; worktreePath: string }[];
  /** Every local branch with its worktree. */
  branchTips: GitRefTip[];
  /** The branches that the worktree setup of each task created. */
  claims: { taskId: string; branchClaims: string[] }[];
};

/** The results of the checks of a pass, and the failed checks for the log of the server. */
export type TaskMergeChecks = {
  entries: Entry[];
  failures: { taskIds: string[]; message: string }[];
};

/**
 * The Git steps of a merge detection pass. Each method runs a sequence of Git calls on the machine
 * of the checkout, so a remote runner pays one round trip for it. The server keeps the results of
 * the passes and fetches the target remotes between the two steps.
 */
export type TaskMergeGitPort = {
  readWorkspace(input: {
    workspaceId: string;
    /** The checkout folder of the workspace, as the settings keep it. */
    checkoutPath: string;
    /** The tasks of the pass. The runner resolves the task worktree of each one. */
    taskIds: readonly string[];
  }): Effect.Effect<TaskMergeWorkspace, TaskStoreError>;
  /**
   * Checks the tasks whose target remotes are current. It reads the target tips. A task whose tips
   * did not move keeps its last result. The other tasks get a check in few Git calls.
   */
  checkTasks(input: {
    gitRepoPath: string;
    checkedAt: string;
    checks: PendingCheck[];
  }): Effect.Effect<TaskMergeChecks, GitPortError>;
};
