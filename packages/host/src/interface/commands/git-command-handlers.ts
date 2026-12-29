import type { GitService } from "../../application/git/git-service";
import type { createGitWorktreeCreationService } from "../../application/git/workspace-worktree-creation";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import {
  parseGitAbortConflictInput,
  parseGitAheadBehindInput,
  parseGitCancelCloneInput,
  parseGitFetchRemoteInput,
  parseGitChangeSelectionInput,
  parseGitCommitAllInput,
  parseGitCommitStagedInput,
  parseGitComparisonTargetInput,
  parseGitCreateWorktreeInput,
  parseGitDiffInput,
  parseGitHistoryPageInput,
  parseGitLocalChangesInput,
  parseGitFilePatchInput,
  parseGitPathInput,
  parseGitPushBranchInput,
  parseGitRebaseBranchInput,
  parseGitRemoveWorktreeInput,
  parseGitScopeInput,
  parseGitSwitchBranchInput,
  parseGitWorktreeStatusInput,
} from "./git-command-inputs";

/** The Git commands that the runner of the checkout runs with its own data. */
export const createGitCommandHandlers = (gitService: GitService) =>
  ({
    git_canonicalize_path: (args) => gitService.canonicalizePath(parseGitPathInput(args)),
    git_cancel_clone: (args) => gitService.cancelClone(parseGitCancelCloneInput(args).destination),
    git_abort_conflict: (args) => gitService.abortConflict(parseGitAbortConflictInput(args)),
    git_change_selection: (args) => gitService.changeSelection(parseGitChangeSelectionInput(args)),
    git_commit_all: (args) => gitService.commitAll(parseGitCommitAllInput(args)),
    git_commit_staged: (args) => gitService.commitStaged(parseGitCommitStagedInput(args)),
    git_comparison_target_get: (args) =>
      gitService.getComparisonTarget(parseGitComparisonTargetInput(args)),
    git_commits_ahead_behind: (args) =>
      gitService.commitsAheadBehind(parseGitAheadBehindInput(args)),
    git_fetch_remote: (args) => gitService.fetchRemote(parseGitFetchRemoteInput(args)),
    git_get_branches: (args) => gitService.getBranches(parseGitScopeInput(args)),
    git_get_current_branch: (args) => gitService.getCurrentBranch(parseGitScopeInput(args)),
    git_get_diff: (args) => gitService.getDiff(parseGitDiffInput(args)),
    git_get_history_page: (args) => gitService.getHistoryPage(parseGitHistoryPageInput(args)),
    git_get_file_patch: (args) => gitService.getFilePatch(parseGitFilePatchInput(args)),
    git_get_local_changes: (args) => gitService.getLocalChanges(parseGitLocalChangesInput(args)),
    git_get_status: (args) => gitService.getStatus(parseGitScopeInput(args)),
    git_get_worktree_status: (args) =>
      gitService.getWorktreeStatus(parseGitWorktreeStatusInput(args)),
    git_pull_branch: (args) => gitService.pullBranch(parseGitScopeInput(args)),
    git_push_branch: (args) => gitService.pushBranch(parseGitPushBranchInput(args)),
    git_rebase_abort: (args) => gitService.rebaseAbort(parseGitScopeInput(args)),
    git_rebase_branch: (args) => gitService.rebaseBranch(parseGitRebaseBranchInput(args)),
    git_remove_worktree: (args) => gitService.removeWorktree(parseGitRemoveWorktreeInput(args)),
    git_switch_branch: (args) => gitService.switchBranch(parseGitSwitchBranchInput(args)),
  }) satisfies HostCommandHandlerDefinitions;

export const createGitWorktreeCreationCommandHandlers = (
  service: ReturnType<typeof createGitWorktreeCreationService>,
) =>
  ({
    git_create_worktree: (args) => service.createWorktree(parseGitCreateWorktreeInput(args)),
  }) satisfies HostCommandHandlerDefinitions;
