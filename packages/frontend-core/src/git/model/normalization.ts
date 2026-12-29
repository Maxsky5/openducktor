import type { GitLocalChanges, GitWorktreeStatus } from "@openducktor/contracts";
import type { DiffScopeState, GitConflict } from "../contracts";

type UpstreamState = Pick<
  DiffScopeState,
  "upstreamAheadBehind" | "upstreamStatus" | "upstreamError"
>;

const toGitConflict = (
  conflict: GitWorktreeStatus["gitConflict"],
  effectiveWorkingDir: string,
): GitConflict | null => {
  if (!conflict) {
    return null;
  }

  return {
    operation: conflict.operation,
    currentBranch: conflict.currentBranch ?? null,
    // Git status supplies the comparison target, not the interrupted operation's target.
    targetBranch: "",
    conflictedFiles: conflict.conflictedFiles,
    output: conflict.output,
    workingDir: conflict.workingDir ?? effectiveWorkingDir,
  };
};

const toUpstreamState = (
  upstreamAheadBehind: GitWorktreeStatus["upstreamAheadBehind"],
): UpstreamState => {
  if (upstreamAheadBehind.outcome === "tracking") {
    return {
      upstreamAheadBehind: {
        ahead: upstreamAheadBehind.ahead,
        behind: upstreamAheadBehind.behind,
      },
      upstreamStatus: "tracking",
      upstreamError: null,
    };
  }

  if (upstreamAheadBehind.outcome === "untracked") {
    // The first push sends the commits that no remote has, so Push shows their count.
    return {
      upstreamAheadBehind: { ahead: upstreamAheadBehind.ahead, behind: 0 },
      upstreamStatus: "untracked",
      upstreamError: null,
    };
  }

  return {
    upstreamAheadBehind: null,
    upstreamStatus: "error",
    upstreamError: upstreamAheadBehind.message,
  };
};

export const toScopeSnapshot = (snapshot: GitWorktreeStatus): DiffScopeState => {
  return {
    branch: snapshot.currentBranch.name ?? null,
    localChanges: null,
    gitConflict: toGitConflict(snapshot.gitConflict, snapshot.snapshot.effectiveWorkingDir),
    fileDiffs: snapshot.fileDiffs,
    fileStatuses: snapshot.fileStatuses,
    uncommittedFileCount: snapshot.fileStatuses.length,
    commitsAheadBehind: snapshot.targetAheadBehind,
    ...toUpstreamState(snapshot.upstreamAheadBehind),
    error: null,
    hashVersion: snapshot.snapshot.hashVersion,
    statusHash: snapshot.snapshot.statusHash,
  };
};

/** The uncommitted scope. Its file list holds every local group, so comment checks see each path. */
export const toLocalScopeSnapshot = (changes: GitLocalChanges): DiffScopeState => {
  return {
    branch: changes.currentBranch.name ?? null,
    localChanges: changes,
    gitConflict: toGitConflict(changes.gitConflict, changes.snapshot.effectiveWorkingDir),
    fileDiffs: [
      ...changes.unstaged.fileDiffs,
      ...changes.staged.fileDiffs,
      ...changes.conflicted.fileDiffs,
    ],
    fileStatuses: changes.fileStatuses,
    uncommittedFileCount: changes.fileStatuses.length,
    commitsAheadBehind: { ahead: 0, behind: 0 },
    ...toUpstreamState(changes.upstreamAheadBehind),
    error: null,
    hashVersion: changes.snapshot.hashVersion,
    statusHash: changes.snapshot.statusHash,
  };
};
