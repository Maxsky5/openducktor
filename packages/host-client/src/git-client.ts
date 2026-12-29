import {
  type GitReadContext,
  type CommitsAheadBehind,
  type GitFileDiff,
  type GitFilePatch,
  type GitFilePatchRequest,
  gitFilePatchRequestSchema,
  type FileStatus,
  type GitBranch,
  type GitChangeSelectionRequest,
  type GitChangeSelectionResult,
  type GitCommitStagedRequest,
  type GitCommitAllResult,
  type GitConflictAbortResult,
  type GitConflictOperation,
  type GitCurrentBranch,
  type GitComparisonTarget,
  type GitTargetBranch,
  type GitFetchRemoteResult,
  type GitHistoryPage,
  type GitHistoryPageRequest,
  type GitLocalChanges,
  type GitPullBranchResult,
  type GitPushBranchResult,
  type GitRebaseAbortResult,
  type GitRebaseBranchResult,
  type GitWorktreeStatus,
  type GitWorktreeSummary,
  gitChangeSelectionRequestSchema,
  gitCommitStagedRequestSchema,
  gitDiffScopeSchema,
  gitHistoryPageRequestSchema,
  type RunnerId,
  type RunnerWorkspaceRef,
} from "@openducktor/contracts";
import type { HostCommandInvoke } from "./invoke-utils";

const gitGetBranches = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
): Promise<GitBranch[]> => {
  return invokeFn("git_get_branches", {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
  });
};

type DirectoryReadArgs = {
  runnerId: RunnerId;
  workspaceId: string;
  workingDir: string | null;
  readContext?: GitReadContext;
};

const gitGetCurrentBranch = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  workingDir?: string,
  readContext?: GitReadContext,
): Promise<GitCurrentBranch> => {
  const args: DirectoryReadArgs = {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    workingDir: workingDir ?? null,
  };
  if (readContext) args.readContext = readContext;
  return invokeFn("git_get_current_branch", args);
};

const gitSwitchBranch = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  branch: string,
  options?: { create?: boolean },
): Promise<GitCurrentBranch> => {
  return invokeFn("git_switch_branch", {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    branch,
    create: options?.create ?? false,
  });
};

const gitCreateWorktree = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  worktreePath: string,
  branch: string,
  options?: { createBranch?: boolean },
): Promise<GitWorktreeSummary> => {
  return invokeFn("git_create_worktree", {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    worktreePath,
    branch,
    createBranch: options?.createBranch ?? false,
  });
};

const gitRemoveWorktree = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  worktreePath: string,
  options?: { force?: boolean },
): Promise<{ ok: boolean }> => {
  return invokeFn("git_remove_worktree", {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    worktreePath,
    force: options?.force ?? false,
  });
};

const gitPushBranch = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  branch: string,
  options?: {
    remote?: string;
    setUpstream?: boolean;
    forceWithLease?: boolean;
    workingDir?: string;
  },
): Promise<GitPushBranchResult> => {
  return invokeFn("git_push_branch", {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    branch,
    remote: options?.remote,
    setUpstream: options?.setUpstream ?? false,
    forceWithLease: options?.forceWithLease ?? false,
    workingDir: options?.workingDir ?? null,
  });
};

const gitPullBranch = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  workingDir?: string,
): Promise<GitPullBranchResult> => {
  return invokeFn("git_pull_branch", {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    workingDir: workingDir ?? null,
  });
};

const gitFetchRemote = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  targetBranch: string,
  options: { force: boolean; workingDir?: string },
): Promise<GitFetchRemoteResult> => {
  return invokeFn("git_fetch_remote", {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    targetBranch,
    workingDir: options.workingDir ?? null,
    force: options.force,
  });
};

const gitGetStatus = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  workingDir?: string,
): Promise<FileStatus[]> => {
  return invokeFn("git_get_status", {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    workingDir: workingDir ?? null,
  });
};

const gitGetDiff = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  targetBranch?: string,
  workingDir?: string,
): Promise<GitFileDiff[]> => {
  return invokeFn("git_get_diff", {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    targetBranch: targetBranch ?? null,
    workingDir: workingDir ?? null,
  });
};

const gitCommitsAheadBehind = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  targetBranch: string,
  workingDir?: string,
): Promise<CommitsAheadBehind> => {
  return invokeFn("git_commits_ahead_behind", {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    targetBranch,
    workingDir: workingDir ?? null,
  });
};

type WorktreeStatusReadArgs = {
  runnerId: RunnerId;
  workspaceId: string;
  targetBranch: string;
  diffScope: "target" | "uncommitted";
  workingDir: string | null;
  readContext?: GitReadContext;
};
const gitGetWorktreeStatus = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  targetBranch: string,
  diffScope?: "target" | "uncommitted",
  workingDir?: string,
  readContext?: GitReadContext,
): Promise<GitWorktreeStatus> => {
  const args: WorktreeStatusReadArgs = {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    targetBranch,
    diffScope: gitDiffScopeSchema.parse(diffScope ?? "target"),
    workingDir: workingDir ?? null,
  };
  if (readContext) args.readContext = readContext;
  return invokeFn("git_get_worktree_status", args);
};

type CommitAllArgs = {
  runnerId: RunnerId;
  workspaceId: string;
  workingDir: string | null;
  message: string;
  expectedBranch?: GitCurrentBranch;
};

const gitCommitAll = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  message: string,
  workingDir?: string,
  expectedBranch?: GitCurrentBranch,
): Promise<GitCommitAllResult> => {
  const args: CommitAllArgs = {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    workingDir: workingDir ?? null,
    message,
  };
  if (expectedBranch) args.expectedBranch = expectedBranch;
  return invokeFn("git_commit_all", args);
};

const gitGetLocalChanges = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  workingDir?: string,
  readContext?: GitReadContext,
  signal?: AbortSignal,
): Promise<GitLocalChanges> => {
  const args: DirectoryReadArgs = {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    workingDir: workingDir ?? null,
  };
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
  checkout: RunnerWorkspaceRef,
  targetBranch: string,
  workingDir?: string,
): Promise<GitRebaseBranchResult> => {
  return invokeFn("git_rebase_branch", {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    targetBranch,
    workingDir: workingDir ?? null,
  });
};

const gitRebaseAbort = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  workingDir?: string,
): Promise<GitRebaseAbortResult> => {
  return invokeFn("git_rebase_abort", {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    workingDir: workingDir ?? null,
  });
};

const gitAbortConflict = async (
  invokeFn: HostCommandInvoke,
  checkout: RunnerWorkspaceRef,
  operation: GitConflictOperation,
  workingDir?: string,
): Promise<GitConflictAbortResult> => {
  return invokeFn("git_abort_conflict", {
    runnerId: checkout.runnerId,
    workspaceId: checkout.workspaceId,
    operation,
    workingDir: workingDir ?? null,
  });
};

export class HostGitClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  async gitGetBranches(checkout: RunnerWorkspaceRef): Promise<GitBranch[]> {
    return gitGetBranches(this.invokeFn, checkout);
  }

  /** A refresh ID lets the reads of one refresh share their directory checks. */
  async gitGetCurrentBranch(
    checkout: RunnerWorkspaceRef,
    workingDir?: string,
    readContext?: GitReadContext,
  ): Promise<GitCurrentBranch> {
    return gitGetCurrentBranch(this.invokeFn, checkout, workingDir, readContext);
  }

  async gitGetComparisonTarget(
    checkout: RunnerWorkspaceRef,
    workingDir: string,
    target: GitTargetBranch,
    readContext?: GitReadContext,
  ): Promise<GitComparisonTarget> {
    const args: DirectoryReadArgs & { target: GitTargetBranch } = {
      runnerId: checkout.runnerId,
      workspaceId: checkout.workspaceId,
      workingDir,
      target,
    };
    if (readContext) args.readContext = readContext;
    return this.invokeFn("git_comparison_target_get", args);
  }

  async gitSwitchBranch(
    checkout: RunnerWorkspaceRef,
    branch: string,
    options?: { create?: boolean },
  ): Promise<GitCurrentBranch> {
    return gitSwitchBranch(this.invokeFn, checkout, branch, options);
  }

  async gitCreateWorktree(
    checkout: RunnerWorkspaceRef,
    worktreePath: string,
    branch: string,
    options?: { createBranch?: boolean },
  ): Promise<GitWorktreeSummary> {
    return gitCreateWorktree(this.invokeFn, checkout, worktreePath, branch, options);
  }

  async gitRemoveWorktree(
    checkout: RunnerWorkspaceRef,
    worktreePath: string,
    options?: { force?: boolean },
  ): Promise<{ ok: boolean }> {
    return gitRemoveWorktree(this.invokeFn, checkout, worktreePath, options);
  }

  async gitPushBranch(
    checkout: RunnerWorkspaceRef,
    branch: string,
    options?: {
      remote?: string;
      setUpstream?: boolean;
      forceWithLease?: boolean;
      workingDir?: string;
    },
  ): Promise<GitPushBranchResult> {
    return gitPushBranch(this.invokeFn, checkout, branch, options);
  }

  async gitPullBranch(
    checkout: RunnerWorkspaceRef,
    workingDir?: string,
  ): Promise<GitPullBranchResult> {
    return gitPullBranch(this.invokeFn, checkout, workingDir);
  }

  /** Without `force`, the host skips a remote that it fetched in the last 5 minutes. */
  async gitFetchRemote(
    checkout: RunnerWorkspaceRef,
    targetBranch: string,
    options: { force: boolean; workingDir?: string },
  ): Promise<GitFetchRemoteResult> {
    return gitFetchRemote(this.invokeFn, checkout, targetBranch, options);
  }

  async gitGetStatus(checkout: RunnerWorkspaceRef, workingDir?: string): Promise<FileStatus[]> {
    return gitGetStatus(this.invokeFn, checkout, workingDir);
  }

  async gitGetDiff(
    checkout: RunnerWorkspaceRef,
    targetBranch?: string,
    workingDir?: string,
  ): Promise<GitFileDiff[]> {
    return gitGetDiff(this.invokeFn, checkout, targetBranch, workingDir);
  }

  async gitCommitsAheadBehind(
    checkout: RunnerWorkspaceRef,
    targetBranch: string,
    workingDir?: string,
  ): Promise<CommitsAheadBehind> {
    return gitCommitsAheadBehind(this.invokeFn, checkout, targetBranch, workingDir);
  }

  async gitGetWorktreeStatus(
    checkout: RunnerWorkspaceRef,
    targetBranch: string,
    diffScope?: "target" | "uncommitted",
    workingDir?: string,
    readContext?: GitReadContext,
  ): Promise<GitWorktreeStatus> {
    return gitGetWorktreeStatus(
      this.invokeFn,
      checkout,
      targetBranch,
      diffScope,
      workingDir,
      readContext,
    );
  }

  async gitCommitAll(
    checkout: RunnerWorkspaceRef,
    message: string,
    workingDir?: string,
    expectedBranch?: GitCurrentBranch,
  ): Promise<GitCommitAllResult> {
    return gitCommitAll(this.invokeFn, checkout, message, workingDir, expectedBranch);
  }

  gitGetFilePatch(request: GitFilePatchRequest, signal?: AbortSignal): Promise<GitFilePatch> {
    return this.invokeFn(
      "git_get_file_patch",
      gitFilePatchRequestSchema.parse(request),
      signal ? { signal } : undefined,
    );
  }

  async gitGetLocalChanges(
    checkout: RunnerWorkspaceRef,
    workingDir?: string,
    readContext?: GitReadContext,
    signal?: AbortSignal,
  ): Promise<GitLocalChanges> {
    return gitGetLocalChanges(this.invokeFn, checkout, workingDir, readContext, signal);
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
    checkout: RunnerWorkspaceRef,
    targetBranch: string,
    workingDir?: string,
  ): Promise<GitRebaseBranchResult> {
    return gitRebaseBranch(this.invokeFn, checkout, targetBranch, workingDir);
  }

  async gitRebaseAbort(
    checkout: RunnerWorkspaceRef,
    workingDir?: string,
  ): Promise<GitRebaseAbortResult> {
    return gitRebaseAbort(this.invokeFn, checkout, workingDir);
  }

  async gitAbortConflict(
    checkout: RunnerWorkspaceRef,
    operation: GitConflictOperation,
    workingDir?: string,
  ): Promise<GitConflictAbortResult> {
    return gitAbortConflict(this.invokeFn, checkout, operation, workingDir);
  }

  /**
   * Stops the clone that runs into `destination` on a runner and removes its files. The command
   * that started the clone then fails. False when no clone runs there.
   */
  async gitCancelClone(runnerId: RunnerId, destination: string): Promise<boolean> {
    return this.invokeFn("git_cancel_clone", { runnerId, destination });
  }

  /** Reads the canonical path of a folder of a runner, before it has a workspace. */
  async gitCanonicalizePath(runnerId: RunnerId, path: string): Promise<string> {
    return this.invokeFn("git_canonicalize_path", { runnerId, repoPath: path });
  }
}
