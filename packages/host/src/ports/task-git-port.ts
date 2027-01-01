import type { DirectMergeRecord, TaskDirectMergeCompleteIntent } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { BoundGitPublication, GitPortError, GitPublicationProgress } from "./git-port";

/** The task branch of a task worktree, and the merge preview into its target when one is given. */
type TaskApprovalBranch = {
  sourceBranch: string;
  /** Null when the read had no target ref. */
  target: {
    uncommittedFileCount: number;
    suggestedSquashCommitMessage: string | undefined;
  } | null;
};

/** The publication state of a direct merge completion, which the server keeps between attempts. */
export type TaskPublicationState = {
  publication?: BoundGitPublication;
  progress?: GitPublicationProgress;
};

/**
 * The coarse Git steps of task commands. Each method runs a sequence of Git calls on the machine
 * of the checkout, so a remote runner pays one round trip for it. The task records and the
 * decisions stay with the caller.
 */
export type TaskGitPort = {
  /**
   * Reads the checked-out branch of a task worktree. It fails when the worktree is detached or has
   * no branch name. With `targetRef`, it also reads the uncommitted changes of the worktree and the
   * suggested squash message of a merge into that target. `targetRef` is a full ref. There is no
   * suggestion when it is a tracking ref that does not exist.
   */
  readApprovalBranch(input: {
    workingDirectory: string;
    repoPath: string;
    targetRef: string | null;
  }): Effect.Effect<TaskApprovalBranch, GitPortError>;
  /**
   * Brings the local target branch of a direct merge up to date with its remote, before the merge.
   * It fetches the remote branch, then checks out and fast-forwards a local branch that is behind.
   * It fails before it changes the checkout when the checkout has uncommitted changes, the fetch
   * fails, the remote branch does not exist, or the two branches diverged. The fetch changes only
   * the tracking ref.
   */
  updateMergeTarget(input: {
    repoPath: string;
    remote: string;
    branch: string;
  }): Effect.Effect<void, GitPortError>;
  /**
   * Undoes a direct merge that nobody pushed when the remote target has commits that the merge does
   * not have, because its push would be refused. It moves the local target branch from
   * `appliedTargetOid` back to `previousTargetOid` and returns `undone`, also when an earlier call
   * already moved it. It fails when the checkout has uncommitted changes. It returns `published`
   * when each push destination has the merge. It returns `kept` when the merge can be pushed, only
   * some destinations have it, or the checkout changed after the merge.
   */
  undoOutdatedMerge(input: {
    repoPath: string;
    remote: string;
    branch: string;
    previousTargetOid: string;
    appliedTargetOid: string;
  }): Effect.Effect<"kept" | "published" | "undone", GitPortError>;
  /**
   * Checks that the checkout at `repoPath` keeps the recorded merge, and publishes its target
   * branch with the consent of the intent. It changes `state` as the publication goes, also when
   * it fails, so a retry continues the recorded publication.
   */
  completePublication(input: {
    repoPath: string;
    intent: Pick<TaskDirectMergeCompleteIntent, "publicationConsent">;
    merge: DirectMergeRecord;
    appliedTargetOid: string | undefined;
    state: TaskPublicationState;
  }): Effect.Effect<void, GitPortError>;
};
