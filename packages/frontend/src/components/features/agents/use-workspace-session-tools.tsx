import type { GitTargetBranch, RunnerId, WorkspaceSessionRefInput } from "@openducktor/contracts";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { RUNNER_TRANSFER_CAPABILITY } from "@openducktor/contracts";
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
import type { SessionWorkFolder } from "@openducktor/frontend-core/workspace-sessions/session-work-folder";
import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";

type WorkspaceSessionToolsProps = {
  isVisible: boolean;
  /** True while the tools panel itself is open, even when the owning session view is hidden. */
  isPanelVisible?: boolean;
  onResolveGitConflict?: ResolveGitConflict;
  conflictAssistanceBlockedReason?: string | null;
  conflictAssistanceIsStarting?: boolean;
  /** The checkout of the workspace of the session. */
  checkout: WorkspaceCheckoutRef;
  workspaceSession: WorkspaceSessionRefInput;
  /** The owner is a session draft. The host has no session record to check its files against. */
  isDraft?: boolean;
  /** The folder of the tools, or why they have none. */
  folder: SessionWorkFolder;
  /** True when the work location can compare with its tracked upstream. */
  allowUpstream: boolean;
  /** The target cannot change now, such as while a draft starts its session. */
  isTargetReadOnly?: boolean;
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
  isPanelVisible = isVisible,
  onResolveGitConflict,
  conflictAssistanceBlockedReason,
  conflictAssistanceIsStarting,
  checkout,
  workspaceSession,
  isDraft = false,
  folder,
  allowUpstream,
  isTargetReadOnly = false,
  git,
  applyTarget,
  isFilesActive,
  onSelectFile,
  repositoryBranchControl,
}: WorkspaceSessionToolsProps) {
  const { sessionId } = workspaceSession;
  const fileSession = isDraft ? null : workspaceSession;
  const contextMode =
    folder.kind === "available" && folder.checkout === "repository" ? "repository" : "worktree";
  const folderUnavailableReason = folder.kind === "unavailable" ? folder.reason : null;
  const { workingDirectory, target } = git;
  const { branchKey, branchReady } = git.branch;
  const {
    sessionKey,
    commentOwner,
    comparison,
    readsRepo,
    diffData,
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
    editable: isPanelVisible && !isTargetReadOnly && hasRepository(checkout),
    allowUpstream,
    applyTarget,
    helpText: "This choice applies only to this session. The session saves it.",
  });
  const conflictedFiles = useMemo(
    () => collectUnmergedFilePaths(diffData.fileStatuses),
    [diffData.fileStatuses],
  );
  const supportsMoves = useHostCapability(RUNNER_TRANSFER_CAPABILITY);
  const writeCheckout = useMemo(
    () =>
      supportsMoves && readsRepo && fileSession
        ? {
            ...readsRepo,
            gitChatOwner: { workspaceId: readsRepo.workspaceId, sessionId: fileSession.sessionId },
          }
        : readsRepo,
    [supportsMoves, readsRepo, fileSession],
  );
  const actions = useAgentStudioGitActions({
    onResolveGitConflict,
    assistanceContextKey: sessionKey,
    conflictRecipientLabel: "agent",
    conflictAssistanceBlockedReason,
    conflictAssistanceIsStarting,
    checkout: writeCheckout,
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
        folderUnavailableReason,
        workspaceSession: fileSession,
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
      folderUnavailableReason,
      isFilesActive,
      markerTarget,
      onSelectFile,
      workingDirectory,
      fileSession,
    ],
  );
  const diffsContent = useMemo(
    () =>
      folderUnavailableReason !== null ? (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          {folderUnavailableReason}
        </p>
      ) : (
        <WorkspaceSessionGitTools
          key={JSON.stringify([checkoutRunnerId, checkoutWorkspaceId, workingDirectory])}
          commentOwner={commentOwner}
          actions={actions}
          diffData={diffData}
          contextMode={contextMode}
          repositoryBranchControl={repositoryBranchControl}
          branchReady={branchReady}
          control={control}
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
      folderUnavailableReason,
      manualRefresh,
      onSelectFile,
      repositoryBranchControl,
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
      ...(fileSession && { workspaceSession: fileSession }),
      unavailableReason: fileUnavailableReason,
    }),
    [branchKey, fileUnavailableReason, rootPath, runnerId, targetBranch, fileSession],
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
  folderUnavailableReason,
  workspaceSession,
  resolvedTarget,
  branchReady,
  isFilesActive,
  onOpenFile,
}: {
  runnerId: RunnerId;
  workingDirectory: string | null;
  folderUnavailableReason: string | null;
  workspaceSession: WorkspaceSessionRefInput | null;
  resolvedTarget: string | null;
  branchReady: boolean;
  isFilesActive: boolean;
  onOpenFile: (file: TaskExecutionSelectedFile) => void;
}): TaskExecutionFileExplorerPanelModel {
  const unavailableReason = folderUnavailableReason ?? (branchReady ? null : "Checking branch...");
  return {
    runnerId,
    rootPath: workingDirectory,
    ...(workspaceSession && { workspaceSession }),
    targetBranch: resolvedTarget,
    unavailableReason,
    isActive: isFilesActive && branchReady,
    onOpenFile,
  };
}
