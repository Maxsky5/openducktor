import type {
  GitReadContext,
  WorkspaceFileTreeContext,
  CommitsAheadBehind,
  GitFileDiff,
  GitFilePatch,
  GitFilePatchRequest,
  FileStatus,
  GitBranch,
  GitCommitAllResult,
  GitConflict,
  GitConflictAbortResult,
  GitConflictOperation,
  GitChangeSelectionRequest,
  GitChangeSelectionResult,
  GitCurrentBranch,
  GitDiffScope,
  GitHistoryPage,
  GitHistoryPageRequest,
  GitMergeMethod,
  GitPullBranchResult,
  GitPushBranchResult,
  GitRebaseAbortResult,
  GitRebaseBranchResult,
  GitUpstreamAheadBehind,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { GitBranchUpdatePort } from "./git-branch-update-port";
import {
  HostOperationError,
  HostPathAccessError,
  HostResourceError,
  HostValidationError,
  type ErrorOf,
  type HostOperationErrorAggregate,
} from "../effect/host-errors";

export const GIT_PORT_ERRORS = [
  HostOperationError,
  HostPathAccessError,
  HostResourceError,
  HostValidationError,
] as const;
export type GitPortError = ErrorOf<typeof GIT_PORT_ERRORS>;

/** One entry of `git worktree list`. A null branch means detached HEAD. */
export type GitWorktreeEntry = {
  worktreePath: string;
  branch: string | null;
};

/** The checkout root and the shared Git directory of a work tree. Both paths are canonical. */
export type GitCheckout = {
  root: string;
  commonDirectory: string;
};

/**
 * Whether the files of Git prove a listed root as a checkout of a repository. `stale` when the
 * files name another checkout or repository, and `unreadable` when the host cannot read them.
 */
export type GitWorktreeConfirmation =
  | { kind: "confirmed" }
  | { kind: "stale" }
  | { kind: "unreadable"; message: string };

export type GitRemote = {
  name: string;
  url: string;
};
export type GitRemoteEndpoint = {
  name: string;
  fetchUrls: string[];
  pushUrls: string[];
};
export type GitChangedFile = {
  path: string;
  originalPath?: string;
  status: string;
};
export type GitFileStatus = FileStatus & {
  originalPath?: string;
};
export type GitFileListEntry = {
  kind: "directory" | "file";
  path: string;
  worktreeKind?: "directory" | "file";
};
export type GitWorktreeStatusData = {
  currentBranch: GitCurrentBranch;
  fileStatuses: FileStatus[];
  fileDiffs: GitFileDiff[];
  targetAheadBehind: CommitsAheadBehind;
  upstreamAheadBehind: GitUpstreamAheadBehind;
  gitConflict?: GitConflict;
};
export type GitLocalChangeGroupData = {
  fileStatuses: GitFileStatus[];
  fileDiffs: GitFileDiff[];
};
export type GitLocalChangesData = {
  currentBranch: GitCurrentBranch;
  fileStatuses: FileStatus[];
  unstaged: GitLocalChangeGroupData;
  staged: GitLocalChangeGroupData;
  conflicted: GitLocalChangeGroupData;
  upstreamAheadBehind: GitUpstreamAheadBehind;
  gitConflict?: GitConflict;
};
export type GitChangeInput = Pick<GitChangeSelectionRequest, "action" | "group" | "selection">;
export type GitHistoryPageInput = {
  /** The checkout that the service confirmed for this read. */
  currentBranch: GitCurrentBranch;
  targetReference: string;
  page?: GitHistoryPageRequest["page"];
};
export type GitPushBranchOptions = {
  remote?: string;
  setUpstream?: boolean;
  forceWithLease?: boolean;
};
export type BoundGitPublication = {
  repoPath: string;
  sourceRef: string;
  sourceOid: string;
  targetRef: string;
  remote: string;
  endpoints: Array<{ identity: string; label: string; url: string }>;
};
export type GitPublicationProgress = {
  sourceOid: string;
  targetRef: string;
  destinations: Array<{
    identity: string;
    outcome: "not_issued" | "refused" | "confirmed" | "uncertain";
  }>;
};
type RemoteBranchObservation = { destinationIdentity: string; oid: string | null };
export type GitMergeBranchRequest = {
  onWorkIssued?: () => void;
  /** `previousOid` is the target commit before the merge. An older runner does not send it. */
  onApplied?: (targetOid: string, previousOid?: string) => void;
  sourceBranch: string;
  targetBranch: string;
  /** The local branch that gets the merge. Without it, Git finds it from `targetBranch`. */
  localTargetBranch?: string;
  sourceWorkingDirectory?: string;
  method: GitMergeMethod;
  squashCommitMessage?: string;
};
type GitMergeBranchResult =
  | {
      outcome: "merged";
      output: string;
    }
  | {
      outcome: "up_to_date";
      output: string;
    }
  | {
      outcome: "conflicts";
      conflictedFiles: string[];
      output: string;
    };
export type GitRefTip = {
  /** The full reference name, such as `refs/heads/main`. */
  ref: string;
  oid: string;
  /** The tree of the commit. */
  treeOid: string;
  /** The worktree that has the branch checked out. */
  worktreePath: string | null;
};
/** One reflog entry of a reference. `oid` is the value that the entry set. */
export type GitReflogEntry = { oid: string; subject: string };
/** A tracking ref that OpenDucktor created, with the commit that it wrote. */
export type OwnedTrackingRef = { ref: string; oid: string };
/** The branch facts of a repository that tell its default branch. */
export type GitBranchRefs = {
  remotes: string[];
  branches: GitBranch[];
  /** The branch that each `refs/remotes/<remote>/HEAD` names. A missing target has no entry. */
  remoteHeads: Record<string, string>;
  head: { kind: "branch"; name: string } | { kind: "unborn"; name: string } | { kind: "detached" };
};
/**
 * The tracked upstream of the current checkout branch (or rebasing branch): its Git tracking ref
 * (`%(upstream)`), configured `branch.<name>.remote` (`"."` for a local upstream), and normalized
 * remote source ref (`branch.<name>.merge`).
 */
type GitTrackedUpstreamTarget = {
  /** The full ref Git resolves `@{upstream}` to, or null when unmapped or untracked. */
  reference: string | null;
  /** The configured `branch.<name>.remote` (`"."` for local), or null when unset. */
  remote: string | null;
  /** The normalized `branch.<name>.merge` source ref (e.g. `refs/heads/main`), or null. */
  mergeRef: string | null;
};
/**
 * The Git port of the machine of a checkout. The runner has all of it. The Git port of the server
 * (`GitPort`) has only the methods that server code calls.
 */
export type MachineGitPort = GitBranchUpdatePort & {
  /** Clones into a new folder. Git and SSH never ask for input, so a missing key or access fails. */
  clone(url: string, destination: string): Effect.Effect<string, GitPortError>;
  /**
   * Stops the clone that runs into `destination` and waits until it removed its files. The clone
   * then fails. False when no clone runs there.
   */
  cancelClone(destination: string): Effect.Effect<boolean>;
  readPublicationTarget(input: {
    repoPath: string;
    sourceRef: string;
    remote: string;
    targetRef: string;
  }): Effect.Effect<BoundGitPublication, GitPortError>;
  inspectPublication(
    target: BoundGitPublication,
  ): Effect.Effect<RemoteBranchObservation[], GitPortError>;
  releaseReadCaptures(): Effect.Effect<void>;
  canonicalizePath(path: string): Effect.Effect<string, HostOperationErrorAggregate>;
  isGitRepository(path: string): Effect.Effect<boolean, GitPortError>;
  /**
   * Reads a directory with one Git process. Null when the directory is not in a work tree.
   * One read context shares one read of each directory.
   */
  readCheckout(
    directory: string,
    readContext?: GitReadContext,
  ): Effect.Effect<GitCheckout | null, GitPortError>;
  /** One read context shares one worktree list of each repository. */
  isRegisteredWorktree(
    repoPath: string,
    worktreePath: string,
    readContext?: GitReadContext,
  ): Effect.Effect<boolean, GitPortError>;
  listWorktrees(repoPath: string): Effect.Effect<GitWorktreeEntry[], GitPortError>;
  /**
   * Proves from the files of Git, without a Git process, that a canonical root is a checkout of
   * the repository with the canonical shared Git directory `commonDirectory`.
   */
  confirmWorktree(root: string, commonDirectory: string): Effect.Effect<GitWorktreeConfirmation>;
  /** True when the folder holds a `.git` entry, which starts a checkout for Git. */
  hasGitEntry(directory: string): Effect.Effect<boolean, GitPortError>;
  getTrackedUpstreamReference(workingDir: string): Effect.Effect<string | null, GitPortError>;
  getTrackedUpstreamTarget(
    workingDir: string,
  ): Effect.Effect<GitTrackedUpstreamTarget, GitPortError>;
  referenceExists(workingDir: string, reference: string): Effect.Effect<boolean, GitPortError>;
  /**
   * True when the commit has every commit of the local branch, so a delete of the branch loses
   * nothing. A branch that does not exist loses nothing either. False when Git does not know the
   * commit, or the runner cannot check it.
   */
  isBranchIncluded(
    repoPath: string,
    branch: string,
    commitOid: string,
  ): Effect.Effect<boolean, GitPortError>;
  listRemotes(workingDir: string): Effect.Effect<GitRemote[], GitPortError>;
  /** The names of the configured remotes, in one Git call. */
  listRemoteNames(workingDir: string): Effect.Effect<string[], GitPortError>;
  listRemoteEndpoints(workingDir: string): Effect.Effect<GitRemoteEndpoint[], GitPortError>;
  listBranches(workingDir: string, remote?: string): Effect.Effect<GitBranch[], GitPortError>;
  readBranchRefs(repoPath: string): Effect.Effect<GitBranchRefs, GitPortError>;
  listFiles(workingDir: string): Effect.Effect<GitFileListEntry[], GitPortError>;
  getFileTreeContext(
    workingDir: string,
    targetBranch?: string,
  ): Effect.Effect<WorkspaceFileTreeContext, GitPortError>;
  listFileRegions(
    workingDir: string,
    regions: string[],
  ): Effect.Effect<GitFileListEntry[], GitPortError>;
  /**
   * Returns the absolute `paths` that Git tracks, or that hold a tracked file, in one Git process.
   * Paths outside `repoPath` are never tracked.
   */
  listTrackedPaths(repoPath: string, paths: string[]): Effect.Effect<string[], GitPortError>;
  getCurrentBranch(
    workingDir: string,
    readContext?: GitReadContext,
  ): Effect.Effect<GitCurrentBranch, GitPortError>;
  getStatus(
    workingDir: string,
    readContext?: GitReadContext,
  ): Effect.Effect<GitFileStatus[], GitPortError>;
  listChangedFiles(
    workingDir: string,
    targetBranch: string,
    readContext?: GitReadContext,
  ): Effect.Effect<GitChangedFile[], GitPortError>;
  getFilePatch(
    workingDir: string,
    input: GitFilePatchRequest,
  ): Effect.Effect<GitFilePatch, GitPortError>;
  getWorktreeStatusData(
    workingDir: string,
    targetBranch: string,
    diffScope: GitDiffScope,
    readContext?: GitReadContext,
  ): Effect.Effect<GitWorktreeStatusData, GitPortError>;
  getLocalChanges(
    workingDir: string,
    readContext?: GitReadContext,
  ): Effect.Effect<GitLocalChangesData, GitPortError>;
  /** Applies a selection that the caller validated against `changes`. */
  changeSelection(
    workingDir: string,
    changes: GitLocalChangesData,
    input: GitChangeInput,
  ): Effect.Effect<Pick<GitChangeSelectionResult, "affectedPaths">, GitPortError>;
  getHistoryPage(
    workingDir: string,
    input: GitHistoryPageInput,
  ): Effect.Effect<GitHistoryPage, GitPortError>;
  createWorktree(
    repoPath: string,
    worktreePath: string,
    branch: string,
    createBranch: boolean,
    startPoint?: string,
  ): Effect.Effect<void, GitPortError>;
  /**
   * Sets the upstream of a new branch to the branch of the same name on `upstreamRemote`. With
   * `requireNewTrackingRef`, an existing tracking ref of that name fails the setup, because the
   * caller chose the name as free and a remote branch that appeared since then must not become the
   * upstream.
   */
  configureBranchUpstream(
    repoPath: string,
    worktreePath: string,
    branch: string,
    upstreamRemote: string,
    requireNewTrackingRef: boolean,
  ): Effect.Effect<OwnedTrackingRef | null, GitPortError>;
  /** Deletes an owned ref only while it still holds the commit that OpenDucktor wrote. */
  deleteOwnedReference(
    repoPath: string,
    owned: OwnedTrackingRef,
  ): Effect.Effect<void, GitPortError>;
  removeWorktree(
    repoPath: string,
    worktreePath: string,
    force: boolean,
  ): Effect.Effect<void, GitPortError>;
  deleteLocalBranch(
    repoPath: string,
    branch: string,
    force: boolean,
    onDeleting?: (branch: { name: string; oid: string }) => void,
  ): Effect.Effect<void, GitPortError>;
  restoreDeletedBranch(
    repoPath: string,
    branch: { name: string; oid: string },
  ): Effect.Effect<void, GitPortError>;
  isAncestor(
    workingDir: string,
    ancestor: string,
    descendant: string,
  ): Effect.Effect<boolean, GitPortError>;
  suggestedSquashCommitMessage(
    workingDir: string,
    sourceBranch: string,
    targetBranch: string,
  ): Effect.Effect<string | undefined, GitPortError>;
  isMergeIncluded(
    repoPath: string,
    targetOid: string,
    appliedTargetOid?: string,
  ): Effect.Effect<boolean, GitPortError>;
  mergeBranch(
    workingDir: string,
    request: GitMergeBranchRequest,
  ): Effect.Effect<GitMergeBranchResult, GitPortError>;
  switchBranch(
    workingDir: string,
    branch: string,
    create: boolean,
  ): Effect.Effect<GitCurrentBranch, GitPortError>;
  /**
   * Moves the checked-out branch forward to `reference`. A branch that has `reference` stays as it
   * is. It fails when the two diverged.
   */
  fastForward(workingDir: string, reference: string): Effect.Effect<void, GitPortError>;
  /**
   * Moves the checked-out branch back to `commitOid`. It fails without a change when that would
   * overwrite an uncommitted change.
   */
  resetKeep(workingDir: string, commitOid: string): Effect.Effect<void, GitPortError>;
  restoreWorktreeToReference(
    workingDirectory: string,
    reference: string,
  ): Effect.Effect<boolean, GitPortError>;
  /** The remotes that a Git panel fetch updates for the current branch and the compare target. */
  resolveFetchRemotes(
    workingDir: string,
    targetBranch: string,
  ): Effect.Effect<string[], GitPortError>;
  /**
   * Fetches the configured refspecs of one remote and prunes deleted branches. Git and SSH never
   * ask for input, so a fetch that needs credentials fails. FETCH_HEAD does not change. Returns
   * the output. A configured ref that is gone fails with
   * `MissingRemoteRefError`.
   */
  fetchRemote(repoPath: string, remote: string): Effect.Effect<string, GitPortError>;
  /**
   * Fetches one remote ref (`sourceRef`) into `trackingRef` and changes no other branch, whatever
   * the configured refspecs are. Returns `missing` when the remote ref no longer exists.
   */
  fetchRemoteTargetRef(
    repoPath: string,
    remote: string,
    sourceRef: string,
    trackingRef: string,
  ): Effect.Effect<{ outcome: "fetched"; output: string } | { outcome: "missing" }, GitPortError>;
  /** Reads the configured `remote.<remote>.fetch` refspecs of a repository. */
  readRemoteFetchRefspecs(repoPath: string, remote: string): Effect.Effect<string[], GitPortError>;
  /** Lists the references that match `for-each-ref` patterns, with their commit and tree. */
  listRefTips(repoPath: string, patterns: string[]): Effect.Effect<GitRefTip[], GitPortError>;
  /** Lists the full names of the references that match `for-each-ref` patterns, and nothing else. */
  listRefNames(repoPath: string, patterns: string[]): Effect.Effect<string[], GitPortError>;
  /**
   * The number of commits that `base` does not have, for each ref that the `for-each-ref` patterns
   * match, in one call. A ref that `base` holds has 0. It needs Git 2.41 or later.
   */
  countCommitsAhead(
    repoPath: string,
    base: string,
    patterns: string[],
  ): Effect.Effect<Map<string, number>, GitPortError>;
  /**
   * The tree of a clean merge of each pair, in one call: `second` merged into `first`. A merge
   * with conflicts gives null.
   */
  mergeTreeOids(
    repoPath: string,
    pairs: readonly { first: string; second: string }[],
  ): Effect.Effect<(string | null)[], GitPortError>;
  /**
   * The reflog entries of each reference, newest first, in one call. A reference without a reflog
   * has no entry in the map. A reference that does not exist fails the call.
   */
  readReflogs(
    repoPath: string,
    refs: readonly string[],
  ): Effect.Effect<Map<string, GitReflogEntry[]>, GitPortError>;
  pullBranch(workingDir: string): Effect.Effect<GitPullBranchResult, GitPortError>;
  commitAll(workingDir: string, message: string): Effect.Effect<GitCommitAllResult, GitPortError>;
  commitStaged(
    workingDir: string,
    message: string,
  ): Effect.Effect<GitCommitAllResult, GitPortError>;
  pushBranch(
    workingDir: string,
    branch: string,
    options?: GitPushBranchOptions,
  ): Effect.Effect<GitPushBranchResult, GitPortError>;
  /** An empty destination list updates only the local tracking ref. */
  pushBoundPublication(
    workingDir: string,
    input: { target: BoundGitPublication; destinationIdentities: string[] },
  ): Effect.Effect<GitPublicationProgress, GitPortError>;
  rebaseBranch(
    workingDir: string,
    targetBranch: string,
  ): Effect.Effect<GitRebaseBranchResult, GitPortError>;
  rebaseAbort(workingDir: string): Effect.Effect<GitRebaseAbortResult, GitPortError>;
  abortConflict(
    workingDir: string,
    operation: GitConflictOperation,
  ): Effect.Effect<GitConflictAbortResult, GitPortError>;
};

/**
 * The Git port that the server and the use cases call. On the server, each method is one runner
 * operation. Add a method here only when server code calls it. The other methods of
 * `MachineGitPort` run only on the runner, inside its own services and coarse operations.
 */
export type GitPort = Pick<
  MachineGitPort,
  | "canonicalizePath"
  | "getCurrentBranch"
  | "getStatus"
  | "isBranchIncluded"
  | "isGitRepository"
  | "isRegisteredWorktree"
  | "listBranches"
  | "listRefTips"
  | "listRemoteEndpoints"
  | "listRemotes"
  | "listWorktrees"
  | "mergeBranch"
  | "pushBranch"
  | "readBranchRefs"
  | "readCheckout"
  | "readPublicationTarget"
  | "referenceExists"
>;
