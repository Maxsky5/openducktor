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
  resolveBuildToolsSelectedTaskId,
  resolveDirectBuildWorktreePath,
} from "./build-tools-paths";
import {
  buildAgentStudioGitPanelBranchIdentityKey,
  resolveAgentStudioGitPanelBranch,
} from "./git-panel-branch";
import type { RepoSettingsInput } from "@openducktor/frontend-core/types/session-slices";
import {
  type BuildToolsSelectedView,
  useAgentStudioBuildToolsBootstrap,
} from "./use-agent-studio-build-tools-bootstrap";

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
  context: {
    repoPath: string | null;
    taskId: string | null;
    selectedTaskId: string | null;
    viewRole: BuildToolsSelectedView["role"];
    sessionWorkingDirectory: string | null;
    hasSelectedTask: boolean;
  };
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
  const buildToolsBootstrap = useAgentStudioBuildToolsBootstrap({
    workspaceRepoPath,
    selectedView,
    isGitTabActive,
  });
  const {
    sessionWorktreePath,
    gitPanelContextMode,
    repositoryBranchIdentityKey,
    selectedTaskId,
    hasSelectedTask,
    isEnabled,
    repoPath,
    taskId,
    taskWorktreeVersion,
  } = taskGitContext(workspaceRepoPath, activeBranch, selectedView, buildToolsBootstrap);
  const panel = useTaskGitPanel({
    repo: repoPath === null ? null : workspaceCheckout,
    taskId,
    contextMode: gitPanelContextMode,
    sessionWorktreePath,
    viewKey: JSON.stringify([
      workspaceCheckout?.workspaceId ?? null,
      taskId,
      selectedView.selectedSession.identity,
    ]),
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
    refreshOnFocus: buildToolsBootstrap.shouldEnableScheduledRefresh && isEnabled,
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
        sessionWorkingDirectory: buildToolsBootstrap.sessionWorkingDirectory,
        isWorktreeResolving: worktree.isResolving,
        isWorktreeMissing,
      }),
    [
      buildToolsBootstrap.sessionWorkingDirectory,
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
      context: {
        repoPath,
        taskId,
        selectedTaskId,
        viewRole: selectedView.role,
        sessionWorkingDirectory: buildToolsBootstrap.sessionWorkingDirectory,
        hasSelectedTask,
      },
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
      buildToolsBootstrap.sessionWorkingDirectory,
      diffData,
      gitPanelContextMode,
      hasSelectedTask,
      isEnabled,
      openInTarget,
      repoPath,
      resolvedGitPanelBranch,
      repositoryBranchIdentityKey,
      selectedTaskId,
      selectedView.role,
      taskId,
      worktree,
    ],
  );
}

function taskGitContext(
  workspaceRepoPath: string | null,
  activeBranch: UseAgentStudioBuildToolsWorktreeSnapshotArgs["activeBranch"],
  selectedView: BuildToolsSelectedView,
  buildToolsBootstrap: ReturnType<typeof useAgentStudioBuildToolsBootstrap>,
) {
  const sessionWorktreePath = resolveDirectBuildWorktreePath({
    repoPath: workspaceRepoPath,
    sessionWorkingDirectory: buildToolsBootstrap.sessionWorkingDirectory,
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
  const selectedTaskId = resolveBuildToolsSelectedTaskId({
    viewTaskId: selectedView.taskId,
    viewSelectedTaskId: selectedView.selectedTask?.id ?? null,
  });
  const hasSelectedTask = selectedTaskId != null;
  const hasWorkflowContext = selectedView.selectedTask !== null || sessionWorktreePath !== null;
  const isEnabled = buildToolsBootstrap.isEnabled && hasSelectedTask && hasWorkflowContext;
  const hasGitContext =
    buildToolsBootstrap.repoPath != null && hasSelectedTask && hasWorkflowContext;
  const repoPath = hasGitContext ? buildToolsBootstrap.repoPath : null;
  const taskId = hasGitContext ? selectedTaskId : null;
  const taskWorktreeVersion = selectedView.selectedTask?.updatedAt ?? null;
  return {
    sessionWorktreePath,
    gitPanelContextMode,
    repositoryBranchIdentityKey,
    selectedTaskId,
    hasSelectedTask,
    isEnabled,
    repoPath,
    taskId,
    taskWorktreeVersion,
  };
}
