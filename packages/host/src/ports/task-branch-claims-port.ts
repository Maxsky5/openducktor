import type { Effect } from "effect";
import type { TaskStoreError } from "./task-repository-ports";

/** A task and the exact local branches that its worktree setup created. */
export type TaskBranchClaims = {
  readonly taskId: string;
  readonly branchClaims: readonly string[];
};

/**
 * The exact local branches that the worktree setup of each task created, in the runner store of the
 * runner that created them. The runner claims and releases branches only inside its own operations,
 * together with the Git change, so the server port (`TaskBranchClaimsPort`) has no `claim` and no
 * `release`.
 */
export type RunnerTaskBranchClaimsPort = {
  /**
   * Records that each task owns its branch. A branch has one owner: a new claim of a name takes it
   * from the task that claimed it before, because Git created the branch again after the earlier
   * branch of that name was deleted.
   */
  claim(input: {
    workspaceId: string;
    claims: readonly { readonly taskId: string; readonly branchName: string }[];
  }): Effect.Effect<void, TaskStoreError>;
  /** Removes the claims of branches that OpenDucktor deleted, for every task of the workspace. */
  release(input: {
    workspaceId: string;
    branchNames: readonly string[];
  }): Effect.Effect<void, TaskStoreError>;
  /** Removes every claim of the tasks, after the server deleted them. */
  forgetTasks(input: {
    workspaceId: string;
    taskIds: readonly string[];
  }): Effect.Effect<void, TaskStoreError>;
  /** The claimed branches of one task. */
  readTask(input: {
    workspaceId: string;
    taskId: string;
  }): Effect.Effect<readonly string[], TaskStoreError>;
  /** The tasks of the workspace that claim a branch, with their claims. */
  list(input: { workspaceId: string }): Effect.Effect<TaskBranchClaims[], TaskStoreError>;
};

/** The branch claims that the server calls. Each method is one runner operation. */
export type TaskBranchClaimsPort = Pick<RunnerTaskBranchClaimsPort, "forgetTasks" | "list"> & {
  /**
   * Records that each task owns its local branches under the branch prefix. Call it before a change
   * of the prefix, so merge detection and cleanup keep finding those branches. A branch goes to the
   * first task in `taskIds` order whose ID it names.
   */
  claimUnderPrefix(input: {
    workspaceId: string;
    repoPath: string;
    taskIds: readonly string[];
    branchPrefix: string;
  }): Effect.Effect<void, TaskStoreError>;
};
