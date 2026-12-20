import type { GitTargetBranch, RunnerId, WorkspaceSessionRefInput } from "@openducktor/contracts";
import type { ReactNode } from "react";
import { useMemo } from "react";
import type { ResolveGitConflict } from "@openducktor/frontend-core/git/conflicts/conflict-assistance";
import { collectUnmergedFilePaths } from "@openducktor/frontend-core/git/model/unmerged-file-paths";
import {
  useWorkspaceSessionGitPanel,
  type WorkspaceSessionGitSource,
} from "@openducktor/frontend-core/git/workspace-session/use-workspace-session-git-panel";
import { useSessionComparisonControl } from "@/features/agent-studio-git/use-session-comparison-control";
import { windowReturnVisibility } from "@/lib/window-return-visibility";
import { useAgentStudioGitActions } from "@/pages/agents/use-agent-studio-git-actions";
import type {
  TaskExecutionFileExplorerPanelModel,
  TaskExecutionSelectedFile,
} from "./task-execution-file-explorer-model";
import { TaskExecutionFileExplorerPanel } from "./task-execution-file-explorer-panel";
import { WorkspaceSessionGitTools } from "./workspace-session-git-tools";
import type { SessionFileContext } from "@/features/file-tabs/session-file-tabs-context";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";

const missingWorkingDirectoryReason = "The selected working directory is unavailable.";

type WorkspaceSessionToolsProps = {
  isVisible: boolean;
  onResolveGitConflict?: ResolveGitConflict;
  conflictAssistanceBlockedReason?: string | null;
  conflictAssistanceIsStarting?: boolean;
  /** The checkout of the workspace of the session. */
  checkout: WorkspaceCheckoutRef;
  workspaceSession: WorkspaceSessionRefInput;
  contextMode: "repository" | "worktree";
  /** The session directory, branch, and target from `useWorkspaceSessionGit`. */
  git: WorkspaceSessionGitSource;
  applyTarget: (target: GitTargetBranch) => Promise<void>;
  /** True while the Files tab is selected in the shown right panel. */
  isFilesActive: boolean;
  /** Opens a file of the Files tab or the Diffs tab in a file tab. */
  onSelectFile: (file: TaskExecutionSelectedFile) => void;
  /** Replaces the read-only repository branch label for a repository-root session. */
  repositoryBranchControl?: ReactNode;
};

/** The session shell owns this hook even when the tools view unmounts. */
export function useWorkspaceSessionTools({
  isVisible,
  onResolveGitConflict,
  conflictAssistanceBlockedReason,
  conflictAssistanceIsStarting,
  checkout,
  workspaceSession,
  contextMode,
  git,
  applyTarget,
  isFilesActive,
  onSelectFile,
  repositoryBranchControl,
}: WorkspaceSessionToolsProps) {
  const { sessionId } = workspaceSession;
  const { workingDirectory, target } = git;
  const { branchKey, branchReady } = git.branch;
  const {
    sessionKey,
    commentOwner,
    comparison,
    readsRepo,
    diffData,
    unavailableReason,
    resolvedTarget: markerTarget,
    applyLocalChanges,
    refresh,
    manualRefresh,
    refreshTools,
  } = useWorkspaceSessionGitPanel({
    isVisible,
    repo: checkout,
    sessionId,
    git,
    visibility: windowReturnVisibility,
  });
  const control = useSessionComparisonControl({
    checkout,
    target,
    editable: isVisible,
    allowUpstream: contextMode === "repository",
    applyTarget,
    helpText: "This choice applies only to this session. The session saves it.",
  });
  const conflictedFiles = useMemo(
    () => collectUnmergedFilePaths(diffData.fileStatuses),
    [diffData.fileStatuses],
  );
  const actions = useAgentStudioGitActions({
    onResolveGitConflict,
    assistanceContextKey: sessionKey,
    conflictRecipientLabel: "agent",
    conflictAssistanceBlockedReason,
    conflictAssistanceIsStarting,
    checkout: readsRepo,
    workingDir: workingDirectory,
    branch: branchReady ? diffData.branch : null,
    contextKey: comparison.contextKey,
    targetBranch: markerTarget ?? "",
    localChanges: diffData.scopeStatesByScope.uncommitted.localChanges,
    upstreamAheadBehind: diffData.upstreamAheadBehind,
    detectedConflict: diffData.gitConflict ?? null,
    detectedConflictedFiles: conflictedFiles,
    worktreeStatusSnapshotKey: diffData.statusSnapshotKey ?? null,
    refreshDiffData: refresh,
    applyLocalChanges,
  });
  const { runnerId: checkoutRunnerId, workspaceId: checkoutWorkspaceId } = checkout;
  // The panel tabs render these views, so they keep their identity while their inputs do.
  const fileModel = useMemo(
    () => ({
      ...workspaceFileModel({
        runnerId: checkoutRunnerId,
        workingDirectory,
        workspaceSession,
        resolvedTarget: markerTarget,
        branchReady,
        isFilesActive,
        onOpenFile: onSelectFile,
      }),
      branchKey,
    }),
    [
      branchKey,
      branchReady,
      checkoutRunnerId,
      isFilesActive,
      markerTarget,
      onSelectFile,
      workingDirectory,
      workspaceSession,
    ],
  );
  const diffsContent = useMemo(
    () => (
      <WorkspaceSessionGitTools
        key={JSON.stringify([checkoutRunnerId, checkoutWorkspaceId, workingDirectory])}
        commentOwner={commentOwner}
        actions={actions}
        diffData={diffData}
        contextMode={contextMode}
        repositoryBranchControl={repositoryBranchControl}
        branchReady={branchReady}
        resolvedTarget={markerTarget}
        control={control}
        unavailableReason={unavailableReason}
        workingDirectory={workingDirectory}
        manualRefresh={manualRefresh}
        onSelectFile={onSelectFile}
      />
    ),
    [
      actions,
      branchReady,
      checkoutRunnerId,
      checkoutWorkspaceId,
      commentOwner,
      contextMode,
      control,
      diffData,
      manualRefresh,
      markerTarget,
      onSelectFile,
      repositoryBranchControl,
      unavailableReason,
      workingDirectory,
    ],
  );
  const filesContent = useMemo(
    () => <TaskExecutionFileExplorerPanel model={fileModel} />,
    [fileModel],
  );
  const { runnerId, rootPath, targetBranch, unavailableReason: fileUnavailableReason } = fileModel;
  const fileContext = useMemo<SessionFileContext>(
    () => ({
      runnerId,
      rootPath,
      targetBranch,
      branchKey,
      workspaceSession,
      unavailableReason: fileUnavailableReason,
    }),
    [branchKey, fileUnavailableReason, rootPath, runnerId, targetBranch, workspaceSession],
  );
  return {
    diffsContent,
    filesContent,
    /** The folder of the Files tab, which the file search of the panels shares. */
    fileContext,
    refresh: isVisible ? refreshTools : null,
  };
}

function workspaceFileModel({
  runnerId,
  workingDirectory,
  workspaceSession,
  resolvedTarget,
  branchReady,
  isFilesActive,
  onOpenFile,
}: {
  runnerId: RunnerId;
  workingDirectory: string | null;
  workspaceSession: WorkspaceSessionRefInput;
  resolvedTarget: string | null;
  branchReady: boolean;
  isFilesActive: boolean;
  onOpenFile: (file: TaskExecutionSelectedFile) => void;
}): TaskExecutionFileExplorerPanelModel {
  let unavailableReason: string | null = null;
  if (!workingDirectory) {
    unavailableReason = missingWorkingDirectoryReason;
  } else if (!branchReady) {
    unavailableReason = "Checking branch...";
  }
  return {
    runnerId,
    rootPath: workingDirectory,
    workspaceSession,
    targetBranch: resolvedTarget,
    unavailableReason,
    isActive: isFilesActive && branchReady,
    onOpenFile,
  };
}
