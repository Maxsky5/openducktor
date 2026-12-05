import {
  type GitReadContext,
  type CommitsAheadBehind,
  type FileDiff,
  type FileStatus,
  type GitBranch,
  type GitChangeSelectionRequest,
  type GitChangeSelectionResult,
  type GitCommitAllRequest,
  type GitCommitStagedRequest,
  type GitCommitAllResult,
  type GitConflictAbortRequest,
  type GitConflictAbortResult,
  type GitConflictOperation,
  type GitCurrentBranch,
  type GitComparisonTarget,
  type GitTargetBranch,
  type GitFetchRemoteRequest,
  type GitFetchRemoteResult,
  type GitHistoryPage,
  type GitHistoryPageRequest,
  type GitLocalChanges,
  type GitPullBranchRequest,
  type GitPullBranchResult,
  type GitPushBranchResult,
  type GitRebaseAbortRequest,
  type GitRebaseAbortResult,
  type GitRebaseBranchRequest,
  type GitRebaseBranchResult,
  type GitWorktreeStatus,
  type GitWorktreeSummary,
  gitChangeSelectionRequestSchema,
  gitCommitStagedRequestSchema,
  gitDiffScopeSchema,
  gitHistoryPageRequestSchema,
} from "@openducktor/contracts";
import type { HostCommandInvoke } from "./invoke-utils";

const gitGetBranches = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
): Promise<GitBranch[]> => {
  return invokeFn("git_get_branches", { repoPath });
};

type DirectoryReadArgs = {
  repoPath: string;
  workingDir: string | null;
  readContext?: GitReadContext;
};

const gitGetCurrentBranch = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  workingDir?: string,
  readContext?: GitReadContext,
): Promise<GitCurrentBranch> => {
  const args: DirectoryReadArgs = { repoPath, workingDir: workingDir ?? null };
  if (readContext) args.readContext = readContext;
  return invokeFn("git_get_current_branch", args);
};

const gitSwitchBranch = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  branch: string,
  options?: { create?: boolean },
): Promise<GitCurrentBranch> => {
  return invokeFn("git_switch_branch", { repoPath, branch, create: options?.create ?? false });
};

const gitCreateWorktree = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  worktreePath: string,
  branch: string,
  options?: { createBranch?: boolean },
): Promise<GitWorktreeSummary> => {
  return invokeFn("git_create_worktree", {
    repoPath,
    worktreePath,
    branch,
    createBranch: options?.createBranch ?? false,
  });
};

const gitRemoveWorktree = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  worktreePath: string,
  options?: { force?: boolean },
): Promise<{ ok: boolean }> => {
  return invokeFn("git_remove_worktree", {
    repoPath,
    worktreePath,
    force: options?.force ?? false,
  });
};

const gitPushBranch = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  branch: string,
  options?: {
    remote?: string;
    setUpstream?: boolean;
    forceWithLease?: boolean;
    workingDir?: string;
  },
): Promise<GitPushBranchResult> => {
  return invokeFn("git_push_branch", {
    repoPath,
    branch,
    remote: options?.remote,
    setUpstream: options?.setUpstream ?? false,
    forceWithLease: options?.forceWithLease ?? false,
    workingDir: options?.workingDir ?? null,
  });
};

const gitPullBranch = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  workingDir?: string,
): Promise<GitPullBranchResult> => {
  const request: GitPullBranchRequest = {
    repoPath,
    workingDir,
  };
  return invokeFn("git_pull_branch", {
    repoPath: request.repoPath,
    workingDir: request.workingDir ?? null,
  });
};

const gitFetchRemote = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  targetBranch: string,
  options: { force: boolean; workingDir?: string },
): Promise<GitFetchRemoteResult> => {
  const request: GitFetchRemoteRequest = {
    repoPath,
    targetBranch,
    workingDir: options.workingDir,
    force: options.force,
  };
  return invokeFn("git_fetch_remote", {
    repoPath: request.repoPath,
    targetBranch: request.targetBranch,
    workingDir: request.workingDir ?? null,
    force: request.force,
  });
};

const gitGetStatus = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  workingDir?: string,
): Promise<FileStatus[]> => {
  return invokeFn("git_get_status", { repoPath, workingDir: workingDir ?? null });
};

const gitGetDiff = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  targetBranch?: string,
  workingDir?: string,
): Promise<FileDiff[]> => {
  return invokeFn("git_get_diff", {
    repoPath,
    targetBranch: targetBranch ?? null,
    workingDir: workingDir ?? null,
  });
};

const gitCommitsAheadBehind = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  targetBranch: string,
  workingDir?: string,
): Promise<CommitsAheadBehind> => {
  return invokeFn("git_commits_ahead_behind", {
    repoPath,
    targetBranch,
    workingDir: workingDir ?? null,
  });
};

type WorktreeStatusReadArgs = {
  repoPath: string;
  targetBranch: string;
  diffScope: "target" | "uncommitted";
  workingDir: string | null;
  readContext?: GitReadContext;
};
const gitGetWorktreeStatus = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  targetBranch: string,
  diffScope?: "target" | "uncommitted",
  workingDir?: string,
  readContext?: GitReadContext,
): Promise<GitWorktreeStatus> => {
  const args: WorktreeStatusReadArgs = {
    repoPath,
    targetBranch,
    diffScope: gitDiffScopeSchema.parse(diffScope ?? "target"),
    workingDir: workingDir ?? null,
  };
  if (readContext) args.readContext = readContext;
  return invokeFn("git_get_worktree_status", args);
};

type CommitAllArgs = {
  repoPath: string;
  workingDir: string | null;
  message: string;
  expectedBranch?: GitCurrentBranch;
};

const gitCommitAll = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  message: string,
  workingDir?: string,
  expectedBranch?: GitCurrentBranch,
): Promise<GitCommitAllResult> => {
  const request: GitCommitAllRequest = {
    repoPath,
    message,
    workingDir,
    expectedBranch,
  };
  const args: CommitAllArgs = {
    repoPath: request.repoPath,
    workingDir: request.workingDir ?? null,
    message: request.message,
  };
  if (request.expectedBranch) args.expectedBranch = request.expectedBranch;
  return invokeFn("git_commit_all", args);
};

const gitGetLocalChanges = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  workingDir?: string,
  readContext?: GitReadContext,
  signal?: AbortSignal,
): Promise<GitLocalChanges> => {
  const args: DirectoryReadArgs = { repoPath, workingDir: workingDir ?? null };
  if (readContext) args.readContext = readContext;
  return invokeFn("git_get_local_changes", args, signal ? { signal } : undefined);
};

const gitChangeSelection = async (
  invokeFn: HostCommandInvoke,
  request: GitChangeSelectionRequest,
): Promise<GitChangeSelectionResult> => {
  const parsed = gitChangeSelectionRequestSchema.parse(request);
  return invokeFn("git_change_selection", { ...parsed, workingDir: parsed.workingDir ?? null });
};

const gitCommitStaged = async (
  invokeFn: HostCommandInvoke,
  request: GitCommitStagedRequest,
): Promise<GitCommitAllResult> => {
  const parsed = gitCommitStagedRequestSchema.parse(request);
  return invokeFn("git_commit_staged", { ...parsed, workingDir: parsed.workingDir ?? null });
};

const gitGetHistoryPage = async (
  invokeFn: HostCommandInvoke,
  request: GitHistoryPageRequest,
): Promise<GitHistoryPage> => {
  const parsed = gitHistoryPageRequestSchema.parse(request);
  return invokeFn("git_get_history_page", { ...parsed, workingDir: parsed.workingDir ?? null });
};

const gitRebaseBranch = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  targetBranch: string,
  workingDir?: string,
): Promise<GitRebaseBranchResult> => {
  const request: GitRebaseBranchRequest = {
    repoPath,
    targetBranch,
    workingDir,
  };
  return invokeFn("git_rebase_branch", {
    repoPath: request.repoPath,
    targetBranch: request.targetBranch,
    workingDir: request.workingDir ?? null,
  });
};

const gitRebaseAbort = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  workingDir?: string,
): Promise<GitRebaseAbortResult> => {
  const request: GitRebaseAbortRequest = {
    repoPath,
    workingDir,
  };
  return invokeFn("git_rebase_abort", {
    repoPath: request.repoPath,
    workingDir: request.workingDir ?? null,
  });
};

const gitAbortConflict = async (
  invokeFn: HostCommandInvoke,
  repoPath: string,
  operation: GitConflictOperation,
  workingDir?: string,
): Promise<GitConflictAbortResult> => {
  const request: GitConflictAbortRequest = {
    repoPath,
    operation,
    workingDir,
  };
  return invokeFn("git_abort_conflict", {
    repoPath: request.repoPath,
    operation: request.operation,
    workingDir: request.workingDir ?? null,
  });
};

export class HostGitClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  async gitGetBranches(repoPath: string): Promise<GitBranch[]> {
    return gitGetBranches(this.invokeFn, repoPath);
  }

  /** A refresh ID lets the reads of one refresh share their directory checks. */
  async gitGetCurrentBranch(
    repoPath: string,
    workingDir?: string,
    readContext?: GitReadContext,
  ): Promise<GitCurrentBranch> {
    return gitGetCurrentBranch(this.invokeFn, repoPath, workingDir, readContext);
  }

  async gitGetComparisonTarget(
    repoPath: string,
    workingDir: string,
    target: GitTargetBranch,
    readContext?: GitReadContext,
  ): Promise<GitComparisonTarget> {
    const args: DirectoryReadArgs & { target: GitTargetBranch } = { repoPath, workingDir, target };
    if (readContext) args.readContext = readContext;
    return this.invokeFn("git_comparison_target_get", args);
  }

  async gitSwitchBranch(
    repoPath: string,
    branch: string,
    options?: { create?: boolean },
  ): Promise<GitCurrentBranch> {
    return gitSwitchBranch(this.invokeFn, repoPath, branch, options);
  }

  async gitCreateWorktree(
    repoPath: string,
    worktreePath: string,
    branch: string,
    options?: { createBranch?: boolean },
  ): Promise<GitWorktreeSummary> {
    return gitCreateWorktree(this.invokeFn, repoPath, worktreePath, branch, options);
  }

  async gitRemoveWorktree(
    repoPath: string,
    worktreePath: string,
    options?: { force?: boolean },
  ): Promise<{ ok: boolean }> {
    return gitRemoveWorktree(this.invokeFn, repoPath, worktreePath, options);
  }

  async gitPushBranch(
    repoPath: string,
    branch: string,
    options?: {
      remote?: string;
      setUpstream?: boolean;
      forceWithLease?: boolean;
      workingDir?: string;
    },
  ): Promise<GitPushBranchResult> {
    return gitPushBranch(this.invokeFn, repoPath, branch, options);
  }

  async gitPullBranch(repoPath: string, workingDir?: string): Promise<GitPullBranchResult> {
    return gitPullBranch(this.invokeFn, repoPath, workingDir);
  }

  /** Without `force`, the host skips a remote that it fetched in the last 5 minutes. */
  async gitFetchRemote(
    repoPath: string,
    targetBranch: string,
    options: { force: boolean; workingDir?: string },
  ): Promise<GitFetchRemoteResult> {
    return gitFetchRemote(this.invokeFn, repoPath, targetBranch, options);
  }

  async gitGetStatus(repoPath: string, workingDir?: string): Promise<FileStatus[]> {
    return gitGetStatus(this.invokeFn, repoPath, workingDir);
  }

  async gitGetDiff(
    repoPath: string,
    targetBranch?: string,
    workingDir?: string,
  ): Promise<FileDiff[]> {
    return gitGetDiff(this.invokeFn, repoPath, targetBranch, workingDir);
  }

  async gitCommitsAheadBehind(
    repoPath: string,
    targetBranch: string,
    workingDir?: string,
  ): Promise<CommitsAheadBehind> {
    return gitCommitsAheadBehind(this.invokeFn, repoPath, targetBranch, workingDir);
  }

  async gitGetWorktreeStatus(
    repoPath: string,
    targetBranch: string,
    diffScope?: "target" | "uncommitted",
    workingDir?: string,
    readContext?: GitReadContext,
  ): Promise<GitWorktreeStatus> {
    return gitGetWorktreeStatus(
      this.invokeFn,
      repoPath,
      targetBranch,
      diffScope,
      workingDir,
      readContext,
    );
  }

  async gitCommitAll(
    repoPath: string,
    message: string,
    workingDir?: string,
    expectedBranch?: GitCurrentBranch,
  ): Promise<GitCommitAllResult> {
    return gitCommitAll(this.invokeFn, repoPath, message, workingDir, expectedBranch);
  }

  async gitGetLocalChanges(
    repoPath: string,
    workingDir?: string,
    readContext?: GitReadContext,
    signal?: AbortSignal,
  ): Promise<GitLocalChanges> {
    return gitGetLocalChanges(this.invokeFn, repoPath, workingDir, readContext, signal);
  }

  async gitChangeSelection(request: GitChangeSelectionRequest): Promise<GitChangeSelectionResult> {
    return gitChangeSelection(this.invokeFn, request);
  }

  async gitCommitStaged(request: GitCommitStagedRequest): Promise<GitCommitAllResult> {
    return gitCommitStaged(this.invokeFn, request);
  }

  async gitGetHistoryPage(request: GitHistoryPageRequest): Promise<GitHistoryPage> {
    return gitGetHistoryPage(this.invokeFn, request);
  }

  async gitRebaseBranch(
    repoPath: string,
    targetBranch: string,
    workingDir?: string,
  ): Promise<GitRebaseBranchResult> {
    return gitRebaseBranch(this.invokeFn, repoPath, targetBranch, workingDir);
  }

  async gitRebaseAbort(repoPath: string, workingDir?: string): Promise<GitRebaseAbortResult> {
    return gitRebaseAbort(this.invokeFn, repoPath, workingDir);
  }

  async gitAbortConflict(
    repoPath: string,
    operation: GitConflictOperation,
    workingDir?: string,
  ): Promise<GitConflictAbortResult> {
    return gitAbortConflict(this.invokeFn, repoPath, operation, workingDir);
  }

  async gitCanonicalizePath(path: string): Promise<string> {
    return this.invokeFn("git_canonicalize_path", { repoPath: path });
  }
}
