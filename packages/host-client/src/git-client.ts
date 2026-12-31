import {
  type GitReadContext,
  type GitFilePatch,
  type GitFilePatchRequest,
  gitFilePatchRequestSchema,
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
  type GitRebaseBranchResult,
  type GitWorktreeStatus,
  gitChangeSelectionRequestSchema,
  gitCommitStagedRequestSchema,
  gitDiffScopeSchema,
  gitHistoryPageRequestSchema,
  type RunnerId,
  type RunnerWorkspaceRef,
} from "@openducktor/contracts";
import type { HostCommandInvoke } from "./invoke-utils";

type GitWriteOwner = { gitChatOwner?: import("@openducktor/contracts").GitChatOwner };
const writeOwner = ({ gitChatOwner }: GitWriteOwner) => (gitChatOwner ? { gitChatOwner } : {});

type DirectoryReadArgs = {
  runnerId: RunnerId;
  workspaceId: string;
  workingDir: string | null;
  readContext?: GitReadContext;
};

type WorktreeStatusReadArgs = {
  runnerId: RunnerId;
  workspaceId: string;
  targetBranch: string;
  diffScope: "target" | "uncommitted";
  workingDir: string | null;
  readContext?: GitReadContext;
};
type CommitAllArgs = {
  runnerId: RunnerId;
  workspaceId: string;
  workingDir: string | null;
  message: string;
  expectedBranch?: GitCurrentBranch;
};

export class HostGitClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  async gitGetBranches(checkout: RunnerWorkspaceRef): Promise<GitBranch[]> {
    return this.invokeFn("git_get_branches", {
      runnerId: checkout.runnerId,
      workspaceId: checkout.workspaceId,
    });
  }

  /** A refresh ID lets the reads of one refresh share their directory checks. */
  async gitGetCurrentBranch(
    checkout: RunnerWorkspaceRef,
    workingDir?: string,
    readContext?: GitReadContext,
  ): Promise<GitCurrentBranch> {
    const args: DirectoryReadArgs = {
      runnerId: checkout.runnerId,
      workspaceId: checkout.workspaceId,
      workingDir: workingDir ?? null,
    };
    if (readContext) args.readContext = readContext;
    return this.invokeFn("git_get_current_branch", args);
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

  async gitSwitchBranch(checkout: RunnerWorkspaceRef, branch: string): Promise<GitCurrentBranch> {
    return this.invokeFn("git_switch_branch", {
      runnerId: checkout.runnerId,
      workspaceId: checkout.workspaceId,
      branch,
      create: false,
    });
  }

  async gitPushBranch(
    checkout: RunnerWorkspaceRef & GitWriteOwner,
    branch: string,
    options?: {
      setUpstream?: boolean;
      forceWithLease?: boolean;
      workingDir?: string;
    },
  ): Promise<GitPushBranchResult> {
    return this.invokeFn("git_push_branch", {
      ...writeOwner(checkout),
      runnerId: checkout.runnerId,
      workspaceId: checkout.workspaceId,
      branch,
      setUpstream: options?.setUpstream ?? false,
      forceWithLease: options?.forceWithLease ?? false,
      workingDir: options?.workingDir ?? null,
    });
  }

  async gitPullBranch(
    checkout: RunnerWorkspaceRef & GitWriteOwner,
    workingDir?: string,
  ): Promise<GitPullBranchResult> {
    return this.invokeFn("git_pull_branch", {
      ...writeOwner(checkout),
      runnerId: checkout.runnerId,
      workspaceId: checkout.workspaceId,
      workingDir: workingDir ?? null,
    });
  }

  /** Without `force`, the host skips a remote that it fetched in the last 5 minutes. */
  async gitFetchRemote(
    checkout: RunnerWorkspaceRef,
    targetBranch: string,
    options: { force: boolean; workingDir?: string },
  ): Promise<GitFetchRemoteResult> {
    return this.invokeFn("git_fetch_remote", {
      runnerId: checkout.runnerId,
      workspaceId: checkout.workspaceId,
      targetBranch,
      workingDir: options.workingDir ?? null,
      force: options.force,
    });
  }

  async gitGetWorktreeStatus(
    checkout: RunnerWorkspaceRef,
    targetBranch: string,
    diffScope?: "target" | "uncommitted",
    workingDir?: string,
    readContext?: GitReadContext,
  ): Promise<GitWorktreeStatus> {
    const args: WorktreeStatusReadArgs = {
      runnerId: checkout.runnerId,
      workspaceId: checkout.workspaceId,
      targetBranch,
      diffScope: gitDiffScopeSchema.parse(diffScope ?? "target"),
      workingDir: workingDir ?? null,
    };
    if (readContext) args.readContext = readContext;
    return this.invokeFn("git_get_worktree_status", args);
  }

  async gitCommitAll(
    checkout: RunnerWorkspaceRef & GitWriteOwner,
    message: string,
    workingDir?: string,
    expectedBranch?: GitCurrentBranch,
  ): Promise<GitCommitAllResult> {
    const args: CommitAllArgs = {
      ...writeOwner(checkout),
      runnerId: checkout.runnerId,
      workspaceId: checkout.workspaceId,
      workingDir: workingDir ?? null,
      message,
    };
    if (expectedBranch) args.expectedBranch = expectedBranch;
    return this.invokeFn("git_commit_all", args);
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
    const args: DirectoryReadArgs = {
      runnerId: checkout.runnerId,
      workspaceId: checkout.workspaceId,
      workingDir: workingDir ?? null,
    };
    if (readContext) args.readContext = readContext;
    return this.invokeFn("git_get_local_changes", args, signal ? { signal } : undefined);
  }

  async gitChangeSelection(
    request: GitChangeSelectionRequest & GitWriteOwner,
  ): Promise<GitChangeSelectionResult> {
    const { gitChatOwner, ...input } = request;
    const parsed = gitChangeSelectionRequestSchema.parse(input);
    return this.invokeFn("git_change_selection", {
      ...parsed,
      ...(gitChatOwner && { gitChatOwner }),
      workingDir: parsed.workingDir ?? null,
    });
  }

  async gitCommitStaged(
    request: GitCommitStagedRequest & GitWriteOwner,
  ): Promise<GitCommitAllResult> {
    const { gitChatOwner, ...input } = request;
    const parsed = gitCommitStagedRequestSchema.parse(input);
    return this.invokeFn("git_commit_staged", {
      ...parsed,
      ...(gitChatOwner && { gitChatOwner }),
      workingDir: parsed.workingDir ?? null,
    });
  }

  async gitGetHistoryPage(request: GitHistoryPageRequest): Promise<GitHistoryPage> {
    const parsed = gitHistoryPageRequestSchema.parse(request);
    return this.invokeFn("git_get_history_page", {
      ...parsed,
      workingDir: parsed.workingDir ?? null,
    });
  }

  async gitRebaseBranch(
    checkout: RunnerWorkspaceRef & GitWriteOwner,
    targetBranch: string,
    workingDir?: string,
  ): Promise<GitRebaseBranchResult> {
    return this.invokeFn("git_rebase_branch", {
      ...writeOwner(checkout),
      runnerId: checkout.runnerId,
      workspaceId: checkout.workspaceId,
      targetBranch,
      workingDir: workingDir ?? null,
    });
  }

  async gitAbortConflict(
    checkout: RunnerWorkspaceRef & GitWriteOwner,
    operation: GitConflictOperation,
    workingDir?: string,
  ): Promise<GitConflictAbortResult> {
    return this.invokeFn("git_abort_conflict", {
      ...writeOwner(checkout),
      runnerId: checkout.runnerId,
      workspaceId: checkout.workspaceId,
      operation,
      workingDir: workingDir ?? null,
    });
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
