import type { CommitsAheadBehind } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { GitPortError } from "./git-port";

/** The remote branch that a local branch tracks. The remote is `"."` for a local branch. */
type GitBranchUpstream = {
  remote: string;
  /** The ref on the remote, such as `refs/heads/main`. */
  mergeRef: string;
  /** The ref that holds the fetched commit, such as `refs/remotes/origin/main`. */
  upstreamRef: string;
};
/** An operation that Git started in a checkout and that the user must end. */
export type GitOperationInProgress =
  | "merge"
  | "rebase"
  | "patch series"
  | "cherry-pick"
  | "revert"
  | "bisect"
  | "cherry-pick or revert";

/** The Git calls of an update that moves a branch forward in its checkout. */
export type GitBranchUpdatePort = {
  /** The checked-out branch, or the branch that a rebase rewrites. Null when HEAD is detached. */
  getTrackingBranch(workingDir: string): Effect.Effect<string | null, GitPortError>;
  /** The configured upstream of any local branch. Null when the branch tracks nothing. */
  readBranchUpstream(
    repoPath: string,
    branch: string,
  ): Effect.Effect<GitBranchUpstream | null, GitPortError>;
  /** The commits that only `commitOid` has (`ahead`) and that only `baseOid` has (`behind`). */
  compareCommits(
    repoPath: string,
    commitOid: string,
    baseOid: string,
  ): Effect.Effect<CommitsAheadBehind, GitPortError>;
  /** The merge, rebase, or other operation that the user did not end, or null. */
  readOperationInProgress(
    repoPath: string,
  ): Effect.Effect<GitOperationInProgress | null, GitPortError>;
  /** True when a submodule has another commit than the index, or local changes. */
  hasChangedSubmodule(repoPath: string): Effect.Effect<boolean, GitPortError>;
  /**
   * The first ignored path that a move of the checkout from one commit to another would overwrite,
   * or null. `fromOid` is null for a branch without commits.
   */
  findIgnoredPathInUpdate(
    repoPath: string,
    fromOid: string | null,
    toOid: string,
  ): Effect.Effect<string | null, GitPortError>;
  /**
   * Moves the checked-out branch forward to a commit. It fails when the move needs a merge commit,
   * or when it would overwrite a local change, an untracked file, or an ignored file.
   */
  fastForwardUnattended(repoPath: string, commitOid: string): Effect.Effect<void, GitPortError>;
};
