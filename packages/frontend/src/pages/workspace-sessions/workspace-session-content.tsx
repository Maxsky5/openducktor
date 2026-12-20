import { isChildPanelKind } from "@/features/session-panels/panel-tab-kinds";
import {
  type ChildSurface,
  ChildSurfaceContext,
} from "@/features/session-panels/session-child-tabs";
import type { WorkspaceSession } from "@openducktor/contracts";
import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { dropChatArchiveDrafts } from "@/components/features/agents/file-preview/use-retained-archive-file-draft";
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { TaskExecutionSelectedFile } from "@/components/features/agents/task-execution-file-explorer-model";
import { useWorkspaceSessionTools } from "@/components/features/agents/use-workspace-session-tools";
import { RepositoryBranchSwitcher } from "@/components/features/repository/repository-branch-switcher";
import { Button } from "@/components/ui/button";
import type { ResolveGitConflict } from "@openducktor/frontend-core/git/conflicts/conflict-assistance";
import {
  BottomPanelSplit,
  SessionPanel,
  SessionPanelSplit,
  type SessionPanelSplitIds,
  type SessionPanelSplitSizes,
  SessionPanelsRoot,
  type SessionPanelsModel,
  type ToolTabViews,
  useNarrowWindow,
} from "@/features/session-panels";
import { FileTabView } from "@/features/file-tabs/file-tab-view";
import {
  type FileTabViewProps,
  type SessionFileTabs,
  SessionFileTabsContext,
} from "@/features/file-tabs/session-file-tabs-context";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useAgentSessionReadModelState, useWorkspaceBranchState } from "@/state/app-state-provider";
import { windowReturnVisibility } from "@/lib/window-return-visibility";
import type { ActiveWorkspace } from "@/types/state-slices";
import { useRequiredWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import type { WorkspaceConflictChatActions } from "./use-workspace-conflict-chat-actions";
import {
  requestWorkspaceGitConflictAssistance,
  workspaceConflictChatKey,
} from "./workspace-git-conflict-assistance";
import { useWorkspaceSessionGit } from "@openducktor/frontend-core/git/workspace-session/use-workspace-session-git";
import { refreshWorkspaceFileQueries } from "@openducktor/frontend-core/queries/filesystem";
import { invalidateGitWorkingDirectoryQueries } from "@openducktor/frontend-core/queries/git";
import { useQueryClient } from "@tanstack/react-query";
import { WorkspaceSessionChatPane } from "./workspace-session-chat-pane";
import { TERMINAL_PANEL_SPLIT_IDS } from "./workspace-session-panel-split-ids";

const TOOLS_PANEL_SPLIT_IDS: SessionPanelSplitIds = {
  group: "workspace-session-tools-layout",
  main: "workspace-session-main-panel",
  panel: "workspace-session-tools-panel",
};
const TOOLS_PANEL_SIZES: SessionPanelSplitSizes = {
  main: 63,
  mainMin: "35%",
  panel: 37,
  panelMin: "30%",
};
const NARROW_TOOLS_PANEL_SIZES: SessionPanelSplitSizes = {
  main: 55,
  mainMin: "30%",
  panel: 45,
  panelMin: "25%",
};

type WorkspaceSessionContentProps = {
  workspace: ActiveWorkspace;
  record: WorkspaceSession;
  isActive: boolean;
  panels: SessionPanelsModel;
};

/** The chat of a session, its right and bottom panels, and the file tabs of the panels. */
/** The branch control of the Git tab. A constant keeps the tab view from rendering again. */
const REPOSITORY_BRANCH_CONTROL = <RepositoryBranchSwitcher layout="inline" />;

export function WorkspaceSessionContent({
  workspace,
  record,
  isActive,
  panels,
}: WorkspaceSessionContentProps): ReactElement {
  // The sessions page shows a session only for a workspace with a checkout.
  const checkout = useRequiredWorkspaceCheckout(workspace);
  const rightPanel = panels.right;
  const isPanelOpen = isActive && rightPanel.isVisible;
  const { activeBranch, isSwitchingBranch } = useWorkspaceBranchState();
  const [chatActions, setChatActions] = useState<WorkspaceConflictChatActions | null>(null);
  const selectedKey = workspaceConflictChatKey(workspace.workspaceId, record.id);
  const onActionsReady = useCallback(
    (ownerKey: string, actions: WorkspaceConflictChatActions | null) => {
      if (ownerKey !== selectedKey) return;
      if (actions) setChatActions(actions);
      else
        setChatActions((current) =>
          current &&
          workspaceConflictChatKey(current.workspace.workspaceId, current.record.id) === ownerKey
            ? null
            : current,
        );
    },
    [selectedKey],
  );
  const assistance =
    chatActions?.record.id === record.id &&
    chatActions.workspace.workspaceId === workspace.workspaceId
      ? chatActions
      : null;
  const onResolveGitConflict = useCallback<ResolveGitConflict>(
    (conflict, assertCurrent = () => {}) =>
      requestWorkspaceGitConflictAssistance({
        workspace,
        record,
        actions: assistance,
        conflict,
        assertCurrent,
      }),
    [assistance, record, workspace],
  );
  const sessionGit = useWorkspaceSessionGit({
    workspace,
    record,
    activeBranch,
    isSwitchingBranch,
    visibility: windowReturnVisibility,
  });
  const { branch, workingDirectory } = sessionGit;
  const { branchKey, refreshBranch } = branch;
  const queryClient = useQueryClient();
  // The tools hook below gives the panel refresh, and the views above it need this callback first.
  const refreshRef = useRef<(() => Promise<void>) | null>(null);
  /** Refreshes Git and files after a file save or a tool change. */
  const refreshAfterChange = useCallback(() => {
    refreshBranch();
    const refresh = isPanelOpen ? refreshRef.current : null;
    if (refresh) {
      // The panel shows a failed read.
      void refresh().catch(() => {});
      return;
    }
    if (!workingDirectory) return;
    void invalidateGitWorkingDirectoryQueries(queryClient, checkout, workingDirectory);
    // File queries render their own refresh errors.
    void refreshWorkspaceFileQueries(queryClient, checkout.runnerId, workingDirectory).catch(
      () => {},
    );
  }, [checkout, isPanelOpen, queryClient, refreshBranch, workingDirectory]);
  const isNarrow = useNarrowWindow();
  const openFile = panels.files.open;
  // A chat link keeps focus in the chat, so the user can keep reading.
  const onSelectLinkedFile = useCallback(
    (file: TaskExecutionSelectedFile) => openFile(file, { focus: false }),
    [openFile],
  );
  const onOpenToolFile = useCallback(
    (file: TaskExecutionSelectedFile) => openFile(file, { focus: true }),
    [openFile],
  );
  const onToolRefresh = refreshAfterChange;
  const workspaceSession = useMemo(
    () => ({ workspaceId: workspace.workspaceId, sessionId: record.id }),
    [workspace.workspaceId, record.id],
  );
  const mainContent = useMemo(
    () => (
      <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
        <WorkspaceSessionChatPane
          key={selectedKey}
          workspace={workspace}
          record={record}
          isActive={isActive}
          onToolRefresh={onToolRefresh}
          onSelectFile={onSelectLinkedFile}
          workingDirectory={workingDirectory}
          branchKey={branchKey}
          onActionsReady={onActionsReady}
        />
      </div>
    ),
    [
      branchKey,
      isActive,
      onActionsReady,
      onSelectLinkedFile,
      onToolRefresh,
      record,
      selectedKey,
      workingDirectory,
      workspace,
    ],
  );
  const {
    diffsContent,
    filesContent,
    fileContext,
    refresh: refreshTools,
  } = useWorkspaceSessionTools({
    isVisible: isPanelOpen,
    onResolveGitConflict,
    conflictAssistanceBlockedReason:
      assistance?.blockedReason ??
      (assistance ? null : "Wait for the selected session to load, or reload session data."),
    conflictAssistanceIsStarting: assistance?.isStarting ?? false,
    checkout,
    workspaceSession,
    contextMode: record.executionTarget.kind === "local_repo_root" ? "repository" : "worktree",
    repositoryBranchControl: REPOSITORY_BRANCH_CONTROL,
    git: sessionGit,
    applyTarget: sessionGit.applyTarget,
    isFilesActive: rightPanel.activeKind === "files",
    onSelectFile: onOpenToolFile,
  });
  const toolTabs = useMemo<ToolTabViews>(
    () => ({ diffs: { content: diffsContent }, files: { content: filesContent } }),
    [diffsContent, filesContent],
  );
  useLayoutEffect(() => {
    refreshRef.current = refreshTools;
    return () => {
      refreshRef.current = null;
    };
  }, [refreshRef, refreshTools]);
  const { backgroundOperations } = useClientConnection();
  const fileTabs = useMemo<SessionFileTabs>(
    () => ({
      context: fileContext,
      renderView: (props) => (
        <WorkspaceSessionFileTabView
          {...props}
          git={sessionGit}
          workspaceSession={workspaceSession}
          onFileSaved={refreshAfterChange}
        />
      ),
      onDiscardDrafts: (drafts: readonly ArchiveFileDraft[]) =>
        dropChatArchiveDrafts(backgroundOperations, workspaceSession, drafts),
    }),
    [backgroundOperations, fileContext, refreshAfterChange, sessionGit, workspaceSession],
  );
  const childSurface = useMemo<ChildSurface>(
    () => ({
      openFile: onSelectLinkedFile,
      renderChat: (row) =>
        row.sideChat.kind === "workspace_session" && (
          <WorkspaceSessionChatPane
            key={row.sideChat.id}
            workspace={workspace}
            record={row.sideChat.record}
            workingDirectory={workingDirectory}
            branchKey={branchKey}
            isActive={isActive}
            onToolRefresh={onToolRefresh}
            onSelectFile={onSelectLinkedFile}
          />
        ),
    }),
    [branchKey, isActive, onSelectLinkedFile, onToolRefresh, workingDirectory, workspace],
  );
  return (
    <ChildSurfaceContext value={childSurface}>
      <SessionFileTabsContext value={fileTabs}>
        <SessionPanelsRoot panels={panels} isActive={isActive}>
          <BottomPanelSplit
            ids={TERMINAL_PANEL_SPLIT_IDS}
            model={panels.bottom}
            className="min-h-0 min-w-0 flex-1 overflow-hidden"
            mainClassName="flex h-full min-h-0 flex-col"
          >
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-panel">
              <SessionPanelSplit
                ids={TOOLS_PANEL_SPLIT_IDS}
                fillsGroup={isNarrow && isChildPanelKind(rightPanel.activeKind)}
                model={rightPanel}
                keepPanelMounted
                direction={isNarrow ? "vertical" : "horizontal"}
                sizes={isNarrow ? NARROW_TOOLS_PANEL_SIZES : TOOLS_PANEL_SIZES}
                separatorLabel={isNarrow ? "Resize bottom panel" : "Resize right panel"}
                className="h-full min-h-0 overflow-hidden"
                mainClassName="h-full min-h-0"
                panelClassName="bg-panel"
                main={mainContent}
                panel={
                  <SessionPanel
                    model={rightPanel}
                    toolTabs={toolTabs}
                    isShown={rightPanel.isVisible}
                  />
                }
              />
            </div>
          </BottomPanelSplit>
        </SessionPanelsRoot>
      </SessionFileTabsContext>
    </ChildSurfaceContext>
  );
}

type WorkspaceSessionGitModel = ReturnType<typeof useWorkspaceSessionGit>;

/**
 * A file tab of a chat. A file in the chat folder waits for the branch of the folder, so a save
 * can check it. A local file outside the folder has no branch.
 */
function WorkspaceSessionFileTabView({
  git,
  workspaceSession,
  onFileSaved,
  ...props
}: FileTabViewProps & {
  git: WorkspaceSessionGitModel;
  workspaceSession: { workspaceId: string; sessionId: string };
  onFileSaved: () => void;
}): ReactElement {
  if (props.tab.file.access === "local") {
    return <FileTabView {...props} workspaceSession={workspaceSession} onFileSaved={onFileSaved} />;
  }
  const view = (
    <FileTabView
      {...props}
      branch={git.branch.previewBranch}
      requireBranch
      workspaceSession={workspaceSession}
      onFileSaved={onFileSaved}
    />
  );
  const { rootBranch, worktreeBranch, refreshBranch } = git.branch;
  if (git.isWorktree) {
    return (
      <BranchCheckedFileView
        label="worktree"
        hasBranch={worktreeBranch.data !== undefined}
        isError={worktreeBranch.isError}
        error={worktreeBranch.error}
        onRetry={() => void worktreeBranch.refetch()}
      >
        {view}
      </BranchCheckedFileView>
    );
  }
  return (
    <BranchCheckedFileView
      label="repository"
      hasBranch={git.hasRootBranch}
      isError={rootBranch.isError}
      error={rootBranch.error}
      onRetry={refreshBranch}
    >
      {view}
    </BranchCheckedFileView>
  );
}

/** Shows the file once the branch of its folder is known, with a retry for a failed read. */
function BranchCheckedFileView({
  label,
  hasBranch,
  isError,
  error,
  onRetry,
  children,
}: {
  label: "worktree" | "repository";
  hasBranch: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {isError ? (
        <div role="alert" className="flex items-center gap-2 border-b border-border p-2 text-sm">
          <span className="min-w-0 flex-1 text-destructive">
            Could not read {label} branch: {errorMessage(error)}
          </span>
          <Button size="sm" variant="outline" onClick={onRetry}>
            Retry branch
          </Button>
        </div>
      ) : null}
      {hasBranch ? (
        <div className="min-h-0 flex-1">{children}</div>
      ) : !isError ? (
        <p role="status" className="p-3 text-sm">
          Checking {label} branch…
        </p>
      ) : null}
    </div>
  );
}

export function WorkspaceSessionReadModelNotice(): ReactElement | null {
  const { sessionReadModelLoadState, workspaceSessionRecordsError, reloadSessionReadModel } =
    useAgentSessionReadModelState();
  const error =
    sessionReadModelLoadState.kind === "failed"
      ? sessionReadModelLoadState.message
      : workspaceSessionRecordsError;
  if (!error) return null;
  return (
    <div role="alert" className="flex items-center gap-3 border-b border-border p-3 text-sm">
      <span className="flex-1 text-destructive">Session data unavailable: {error}</span>
      <Button size="sm" variant="outline" onClick={reloadSessionReadModel}>
        Retry
      </Button>
    </div>
  );
}
