import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import {
  resolveTaskExecutionFileExplorerRoot,
  resolveTaskExecutionFileExplorerTargetBranch,
} from "@openducktor/frontend-core/git/task/task-worktree-paths";
import type { AgentStudioBuildToolsWorktreeSnapshot } from "@/features/agent-studio-build-tools/use-agent-studio-build-tools-worktree-snapshot";
import type { SessionFileContext } from "@/features/file-tabs/session-file-tabs-context";

type FileContextSnapshot = Pick<
  AgentStudioBuildToolsWorktreeSnapshot,
  | "diffData"
  | "gitPanelContextMode"
  | "worktree"
  | "targetBranchState"
  | "repositoryBranchIdentityKey"
  | "resolvedGitPanelBranch"
>;

/**
 * The folder of the files of a task: its worktree, or the repository when the task works there.
 * The Files tab and the file search of the panels read it.
 */
export const taskSessionFileContext = (
  snapshot: FileContextSnapshot,
  workspaceCheckout: WorkspaceCheckoutRef | null,
): SessionFileContext & { branchKey: string } => {
  const { diffData, gitPanelContextMode, worktree } = snapshot;
  const root = resolveTaskExecutionFileExplorerRoot({
    workspaceRepoPath: workspaceCheckout?.repoPath ?? null,
    contextMode: gitPanelContextMode,
    worktreePath: worktree.path,
    isWorktreeResolving: worktree.isResolving,
    worktreeError: worktree.error,
  });
  const targetBranch = resolveTaskExecutionFileExplorerTargetBranch({
    contextMode: gitPanelContextMode,
    targetBranch: diffData.comparisonReference ?? null,
    upstreamStatus: diffData.upstreamStatus,
    hasLoadedRepositoryStatus: diffData.loadedScopesByScope.uncommitted,
    targetBranchValidationError: snapshot.targetBranchState.validationError,
  });
  const branchKey = snapshot.repositoryBranchIdentityKey?.startsWith("detached:")
    ? snapshot.repositoryBranchIdentityKey
    : (snapshot.resolvedGitPanelBranch ?? "__unknown_branch__");
  return { ...root, runnerId: workspaceCheckout?.runnerId ?? null, targetBranch, branchKey };
};
