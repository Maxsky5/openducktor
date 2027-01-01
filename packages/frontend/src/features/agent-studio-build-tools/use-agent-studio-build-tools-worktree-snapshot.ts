import { useMemo } from "react";
import type { GitCurrentBranch } from "@openducktor/contracts";
import type { DiffDataState } from "@openducktor/frontend-core/git/contracts";
import type { GitPanelReads } from "@openducktor/frontend-core/git/reads/use-git-panel-reads";
import type {
  GitRefresh,
  ManualRefresh,
} from "@openducktor/frontend-core/git/refresh/use-git-refresh";
import type { TaskGitContextMode } from "@openducktor/frontend-core/git/task/task-worktree-paths";
import { useTaskGitPanel } from "@openducktor/frontend-core/git/task/use-task-git-panel";
import type { TaskWorktreeState } from "@openducktor/frontend-core/git/task/use-task-worktree";
import type { useSessionComparison } from "@openducktor/frontend-core/git/use-session-comparison";
import type { TaskTargetBranchState } from "@openducktor/frontend-core/lib/target-branch";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { windowReturnVisibility } from "@/lib/window-return-visibility";
import {
  type BuildToolsOpenInTarget,
  resolveBuildToolsOpenInTarget,
  resolveDirectBuildWorktreePath,
} from "./build-tools-paths";
import {
  buildAgentStudioGitPanelBranchIdentityKey,
  resolveAgentStudioGitPanelBranch,
} from "./git-panel-branch";
import type { RepoSettingsInput } from "@openducktor/frontend-core/types/session-slices";
import type { AgentStudioOrchestrationSelectionContext } from "@/pages/agents/use-agent-studio-orchestration-controller";

export type BuildToolsSelectedView = Pick<
  AgentStudioOrchestrationSelectionContext["view"],
  "role" | "taskId" | "selectedTask" | "selectedSession"
>;

type UseAgentStudioBuildToolsWorktreeSnapshotArgs = {
  /** The checkout of the active workspace, or null when it has none on this computer. */
  workspaceCheckout: WorkspaceCheckoutRef | null;
  activeBranch: GitCurrentBranch | null;
  selectedView: BuildToolsSelectedView;
  isGitTabActive: boolean;
  isRightPanelOpen: boolean;
  repoSettings: RepoSettingsInput | null;
  repoSettingsError: Error | null;
  loadRepoSettings: () => Promise<RepoSettingsInput>;
};

export type AgentStudioBuildToolsWorktreeSnapshot = {
  isEnabled: boolean;
  gitPanelContextMode: TaskGitContextMode;
  targetBranchState: TaskTargetBranchState;
  resolvedGitPanelBranch: string | null;
  repositoryBranchIdentityKey: string | null;
  worktree: TaskWorktreeState;
  diffData: DiffDataState;
  comparison?: ReturnType<typeof useSessionComparison>;
  openInTarget: BuildToolsOpenInTarget;
  /** Refreshes the shown Git context. A caller can add its own file reads. */
  refreshWorktree: GitRefresh;
  /** Shows the local changes that a Git change returned. */
  applyLocalChanges: GitPanelReads["applyLocalChanges"];
  /** The manual Refresh of the shown context. */
  manualRefresh: ManualRefresh;
};

export function useAgentStudioBuildToolsWorktreeSnapshot({
  workspaceCheckout,
  activeBranch,
  selectedView,
  isGitTabActive,
  isRightPanelOpen,
  repoSettings,
  repoSettingsError,
  loadRepoSettings,
}: UseAgentStudioBuildToolsWorktreeSnapshotArgs): AgentStudioBuildToolsWorktreeSnapshot {
  const workspaceRepoPath = workspaceCheckout?.repoPath ?? null;
  const sessionIdentity = selectedView.selectedSession.identity;
  const sessionWorkingDirectory =
    workspaceRepoPath && !selectedView.selectedSession.worktreeUnavailable
      ? (sessionIdentity?.workingDirectory ?? null)
      : null;
  const {
    sessionWorktreePath,
    gitPanelContextMode,
    repositoryBranchIdentityKey,
    hasSelectedTask,
    repoPath,
    taskId,
    taskWorktreeVersion,
  } = taskGitContext(workspaceRepoPath, activeBranch, selectedView, sessionWorkingDirectory);
  const isEnabled = isGitTabActive && repoPath !== null;
  const panel = useTaskGitPanel({
    repo: repoPath === null ? null : workspaceCheckout,
    taskId,
    contextMode: gitPanelContextMode,
    sessionWorktreePath,
    sessionIssue: selectedView.selectedSession.worktreeUnavailable,
    viewKey: JSON.stringify([workspaceCheckout?.workspaceId ?? null, taskId, sessionIdentity]),
    repositoryBranchKey: repositoryBranchIdentityKey,
    savedTarget: selectedView.selectedTask?.targetBranch,
    savedTargetError: selectedView.selectedTask?.targetBranchError ?? null,
    taskWorktreeVersion,
    repoSettings,
    repoSettingsError,
    loadRepoSettings,
    isEnabled,
    resolveWorktree: isRightPanelOpen,
    hasSelectedTask,
    refreshOnFocus: isEnabled && sessionIdentity !== null,
    visibility: windowReturnVisibility,
  });
  const { worktree, diffData, currentBranch, queriedWorktreePath } = panel;
  const isWorktreeMissing = worktree.status === "missing";
  const resolvedGitPanelBranch = resolveAgentStudioGitPanelBranch({
    contextMode: gitPanelContextMode,
    workspaceActiveBranch: currentBranch ?? activeBranch,
    diffBranch: diffData.branch,
  });
  const openInTarget = useMemo(
    () =>
      resolveBuildToolsOpenInTarget({
        contextMode: gitPanelContextMode,
        repoPath: workspaceRepoPath,
        worktreePath: diffData.worktreePath,
        queriedWorktreePath,
        sessionWorkingDirectory,
        isWorktreeResolving: worktree.isResolving,
        isWorktreeMissing,
      }),
    [
      sessionWorkingDirectory,
      diffData.worktreePath,
      gitPanelContextMode,
      isWorktreeMissing,
      worktree.isResolving,
      queriedWorktreePath,
      workspaceRepoPath,
    ],
  );

  return useMemo(
    () => ({
      isEnabled,
      gitPanelContextMode,
      targetBranchState: panel.targetBranchState,
      resolvedGitPanelBranch,
      repositoryBranchIdentityKey,
      worktree,
      diffData,
      comparison: panel.comparison,
      openInTarget,
      refreshWorktree: panel.refresh,
      applyLocalChanges: panel.applyLocalChanges,
      manualRefresh: panel.manualRefresh,
    }),
    [
      panel.applyLocalChanges,
      panel.comparison,
      panel.manualRefresh,
      panel.refresh,
      panel.targetBranchState,
      diffData,
      gitPanelContextMode,
      isEnabled,
      openInTarget,
      resolvedGitPanelBranch,
      repositoryBranchIdentityKey,
      worktree,
    ],
  );
}

function taskGitContext(
  workspaceRepoPath: string | null,
  activeBranch: UseAgentStudioBuildToolsWorktreeSnapshotArgs["activeBranch"],
  selectedView: BuildToolsSelectedView,
  sessionWorkingDirectory: string | null,
) {
  const sessionWorktreePath = resolveDirectBuildWorktreePath({
    repoPath: workspaceRepoPath,
    sessionWorkingDirectory,
  });
  // Every agent session of a task works in the task worktree, whatever its role.
  const usesTaskWorktree =
    (selectedView.role !== null && selectedView.selectedTask != null) ||
    sessionWorktreePath != null;
  const gitPanelContextMode: TaskGitContextMode = usesTaskWorktree ? "worktree" : "repository";
  const repositoryBranchIdentityKey =
    gitPanelContextMode === "repository"
      ? buildAgentStudioGitPanelBranchIdentityKey(activeBranch)
      : null;
  const selectedTaskId = selectedView.taskId || null;
  const hasSelectedTask = selectedTaskId != null;
  const hasWorkflowContext = selectedView.selectedTask !== null || sessionWorktreePath !== null;
  const hasGitContext = Boolean(workspaceRepoPath) && hasSelectedTask && hasWorkflowContext;
  const repoPath = hasGitContext ? workspaceRepoPath : null;
  const taskId = hasGitContext ? selectedTaskId : null;
  const taskWorktreeVersion = selectedView.selectedTask?.updatedAt ?? null;
  return {
    sessionWorktreePath,
    gitPanelContextMode,
    repositoryBranchIdentityKey,
    hasSelectedTask,
    repoPath,
    taskId,
    taskWorktreeVersion,
  };
}
