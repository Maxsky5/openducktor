import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { isChildPanelKind } from "@/features/session-panels/panel-tab-kinds";
import {
  type ChildSurface,
  ChildSurfaceContext,
} from "@/features/session-panels/session-child-tabs";
import type {
  GitCurrentBranch,
  WorkspaceSession,
  WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { dropChatArchiveDrafts } from "@/components/features/agents/file-preview/use-retained-archive-file-draft";
import {
  createContext,
  type ReactElement,
  type ReactNode,
  use,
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
  SessionPanelFolderContext,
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
import { useIsSwitchingBranch } from "@/state/operations/workspace/branch-switches";
import { windowReturnVisibility } from "@/lib/window-return-visibility";
import type { ActiveWorkspace } from "@/types/state-slices";
import type { WorkspaceConflictChatActions } from "./use-workspace-conflict-chat-actions";
import {
  requestWorkspaceGitConflictAssistance,
  workspaceConflictChatKey,
} from "./workspace-git-conflict-assistance";
import { useDraftStartupPending } from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import { useWorkspaceSessionBranch } from "@openducktor/frontend-core/git/workspace-session/use-workspace-session-branch";
import {
  useSessionTarget,
  useWorkspaceSessionGit,
} from "@openducktor/frontend-core/git/workspace-session/use-workspace-session-git";
import {
  type SessionSubject,
  sessionSubjectId,
  type SessionWorkFolder,
} from "@openducktor/frontend-core/workspace-sessions/session-work-folder";
import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import {
  readableWorkspace,
  type WorkspaceCheckoutRef,
  type WorkspaceRunnerRef,
} from "@openducktor/frontend-core/workspaces/workspace-runner";
import { refreshWorkspaceFileQueries } from "@openducktor/frontend-core/queries/filesystem";
import { invalidateGitWorkingDirectoryQueries } from "@openducktor/frontend-core/queries/git";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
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
  /** The runner of the session. A draft can have an offline runner, or none. */
  runner: WorkspaceRunnerRef | null;
  /** The session, or the draft that starts it, a stable object. */
  subject: SessionSubject;
  /** The folder of the session tools, a stable object. */
  folder: SessionWorkFolder;
  /** The main area of a draft. A session shows its chat. */
  draftMain: ReactNode;
  isActive: boolean;
  panels: SessionPanelsModel;
};

/**
 * The checkout that the tools use. The server knows no folder on an offline runner. The tool folder
 * of the draft is then unavailable, so nothing reads the empty path. No project has no checkout, and
 * its tools read no Git.
 */
const contentCheckout = (
  workspaceId: string,
  runner: WorkspaceRunnerRef | null,
): WorkspaceCheckoutRef => ({
  workspaceId,
  runnerId: runner?.runnerId ?? "",
  repoPath: runner?.repoPath ?? "",
});

const DRAFT_CONFLICT_REASON = "Send the first message to start the session first.";

/**
 * The chat of a session or the composer of its draft, the right and bottom panels, and the file
 * tabs of the panels. A draft and its session share one place in the tree, so the panels stay
 * mounted when the session starts.
 */
export function WorkspaceSessionContent({
  workspace,
  runner,
  subject,
  folder,
  draftMain,
  isActive,
  panels,
}: WorkspaceSessionContentProps): ReactElement {
  const { workspaceId } = workspace;
  const checkout = useMemo(() => contentCheckout(workspaceId, runner), [runner, workspaceId]);
  const sessionId = sessionSubjectId(subject);
  const record = subject.kind === "session" ? subject.record : null;
  const isDraft = subject.kind === "draft";
  // The first message is on its way, so the draft options cannot change.
  const isDraftStarting = useDraftStartupPending(isDraft ? sessionId : null);
  const target = useSessionTarget(workspaceId, subject);
  const rightPanel = panels.right;
  const isPanelOpen = isActive && rightPanel.isVisible;
  const branchState = useWorkspaceBranchState();
  const isActiveCheckout = useRunnerSelection(workspace).runnerId === checkout.runnerId;
  const activeBranch = isActiveCheckout ? branchState.activeBranch : null;
  const isSwitchingBranch = useIsSwitchingBranch(checkout);
  const selectedKey = workspaceConflictChatKey(workspaceId, sessionId);
  const { onActionsReady, ...conflictHelp } = useConflictHelp(workspace, record, selectedKey);
  const sessionGit = useWorkspaceSessionGit({
    repo: checkout,
    isReadable: isActive && readableWorkspace(runner) !== null,
    folder,
    target,
    activeBranch,
    isSwitchingBranch,
    visibility: windowReturnVisibility,
  });
  const { branch, workingDirectory } = sessionGit;
  const { branchKey, refreshBranch } = branch;
  const currentFolderBranch = useFolderBranch(
    branch,
    workingDirectory !== checkout.repoPath,
    activeBranch,
  );
  const queryClient = useQueryClient();
  // The tools hook below gives the panel refresh, and the views above it need this callback first.
  const refreshRef = useRef<(() => Promise<void>) | null>(null);
  const isPanelOpenRef = useRef(isPanelOpen);
  useLayoutEffect(() => {
    isPanelOpenRef.current = isPanelOpen;
  }, [isPanelOpen]);
  /** Refreshes Git and files after a file save or a tool change. */
  const refreshAfterChange = useCallback(() => {
    refreshBranch();
    const refresh = isPanelOpenRef.current ? refreshRef.current : null;
    if (refresh) {
      // The panel shows a failed read.
      void refresh().catch(() => {});
      return;
    }
    if (workingDirectory) refreshFolderQueries(queryClient, checkout, workingDirectory);
  }, [checkout, queryClient, refreshBranch, workingDirectory]);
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
  const owner = useMemo(() => ({ workspaceId, sessionId }), [workspaceId, sessionId]);
  const chat = useMemo(
    () =>
      record && (
        <WorkspaceSessionChatPane
          key={selectedKey}
          workspace={workspace}
          record={record}
          isActive={isActive}
          onToolRefresh={refreshAfterChange}
          onSelectFile={onSelectLinkedFile}
          workingDirectory={workingDirectory}
          branchKey={branchKey}
          onActionsReady={onActionsReady}
        />
      ),
    [
      branchKey,
      isActive,
      onActionsReady,
      onSelectLinkedFile,
      refreshAfterChange,
      record,
      selectedKey,
      workingDirectory,
      workspace,
    ],
  );
  const mainContent = useMemo(
    () => (
      <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
        {chat ?? draftMain}
      </div>
    ),
    [chat, draftMain],
  );
  const sessionRunnerId = runner?.runnerId;
  const repositoryBranchControl = useMemo(
    () => <RepositoryBranchSwitcher layout="inline" runnerId={sessionRunnerId} />,
    [sessionRunnerId],
  );
  const {
    diffsContent,
    filesContent,
    fileContext,
    refresh: refreshTools,
  } = useWorkspaceSessionTools({
    isVisible: isPanelOpen,
    isPanelVisible: rightPanel.isVisible,
    onResolveGitConflict: conflictHelp.onResolve,
    conflictAssistanceBlockedReason: conflictHelp.blockedReason,
    conflictAssistanceIsStarting: conflictHelp.isStarting,
    checkout,
    workspaceSession: owner,
    isDraft,
    folder,
    allowUpstream: target.location === "local_repo_root",
    isTargetReadOnly: isDraftStarting,
    repositoryBranchControl,
    git: sessionGit,
    applyTarget: target.applyTarget,
    isFilesActive: isPanelOpen && rightPanel.activeKind === "files",
    onSelectFile: onOpenToolFile,
  });
  const toolTabs = useMemo<ToolTabViews>(
    () => ({
      diffs: { content: diffsContent },
      files: { content: filesContent },
    }),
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
      renderView: (props) => {
        const { rootPath, access } = props.tab.file;
        if (access === "local")
          return (
            <FileTabView {...props} workspaceSession={owner} onFileSaved={refreshAfterChange} />
          );
        return rootPath === workingDirectory ? (
          <CurrentFolderFileTab
            {...props}
            isShown={isActive && props.isShown}
            checkout={checkout}
            workspaceSession={isDraft ? undefined : owner}
            onFileSaved={refreshAfterChange}
          />
        ) : (
          <OtherFolderFileTab
            {...props}
            checkout={checkout}
            activeBranch={activeBranch}
            isSwitchingBranch={isSwitchingBranch}
          />
        );
      },
      onDiscardDrafts: (drafts: readonly ArchiveFileDraft[]) =>
        dropChatArchiveDrafts(backgroundOperations, owner, drafts),
    }),
    [
      activeBranch,
      backgroundOperations,
      checkout,
      fileContext,
      isActive,
      isDraft,
      isSwitchingBranch,
      owner,
      refreshAfterChange,
      workingDirectory,
    ],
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
            onToolRefresh={refreshAfterChange}
            onSelectFile={onSelectLinkedFile}
          />
        ),
    }),
    [branchKey, isActive, onSelectLinkedFile, refreshAfterChange, workingDirectory, workspace],
  );
  const panelFolder = useMemo(
    () => ({ directory: workingDirectory, isDraft }),
    [isDraft, workingDirectory],
  );
  const rightPanelElement = useMemo(
    () => <SessionPanel model={rightPanel} toolTabs={toolTabs} isShown={rightPanel.isVisible} />,
    [rightPanel, toolTabs],
  );
  return (
    <ChildSurfaceContext value={childSurface}>
      <SessionFileTabsContext value={fileTabs}>
        <SessionPanelFolderContext value={panelFolder}>
          <CurrentFolderBranchContext value={currentFolderBranch}>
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
                    main={mainContent}
                    panel={rightPanelElement}
                  />
                </div>
              </BottomPanelSplit>
            </SessionPanelsRoot>
          </CurrentFolderBranchContext>
        </SessionPanelFolderContext>
      </SessionFileTabsContext>
    </ChildSurfaceContext>
  );
}

/** The help of the session agent with a Git conflict. A draft, without a record, has no agent yet. */
function useConflictHelp(
  workspace: ActiveWorkspace,
  record: WorkspaceSession | null,
  selectedKey: string,
) {
  const [chatActions, setChatActions] = useState<WorkspaceConflictChatActions | null>(null);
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
    chatActions &&
    workspaceConflictChatKey(chatActions.workspace.workspaceId, chatActions.record.id) ===
      selectedKey
      ? chatActions
      : null;
  const onResolve = useCallback<ResolveGitConflict>(
    async (conflict, assertCurrent = () => {}) => {
      if (record === null) throw new Error(DRAFT_CONFLICT_REASON);
      return requestWorkspaceGitConflictAssistance({
        workspace,
        record,
        actions: assistance,
        conflict,
        assertCurrent,
      });
    },
    [assistance, record, workspace],
  );
  const loadingReason = assistance
    ? null
    : "Wait for the selected session to load, or reload session data.";
  return {
    onActionsReady,
    onResolve,
    blockedReason: record ? (assistance?.blockedReason ?? loadingReason) : DRAFT_CONFLICT_REASON,
    isStarting: assistance?.isStarting ?? false,
  };
}

/** Marks the Git data and the files of a folder as old. The views show their own read errors. */
const refreshFolderQueries = (
  queryClient: QueryClient,
  checkout: WorkspaceCheckoutRef,
  directory: string,
): void => {
  void invalidateGitWorkingDirectoryQueries(queryClient, checkout, directory);
  void refreshWorkspaceFileQueries(queryClient, checkout.runnerId, directory).catch(() => {});
};

type FolderBranch = {
  previewBranch: string | null;
  refreshBranch: () => void;
  hasBranch: boolean;
  isError: boolean;
  error: unknown;
  retry: () => void;
};

/** The branch state that a file tab reads. It changes only when one of its fields changes. */
const useFolderBranch = (
  {
    rootBranch,
    worktreeBranch,
    refreshBranch,
    previewBranch,
  }: ReturnType<typeof useWorkspaceSessionBranch>,
  isWorktree: boolean,
  activeBranch: GitCurrentBranch | null,
): FolderBranch => {
  const { data, isError, error } = isWorktree ? worktreeBranch : rootBranch;
  const hasBranch = data !== undefined || (!isWorktree && activeBranch !== null);
  const { refetch } = worktreeBranch;
  return useMemo(
    () => ({
      previewBranch,
      refreshBranch,
      hasBranch,
      isError,
      error,
      retry: isWorktree ? () => void refetch() : refreshBranch,
    }),
    [error, hasBranch, isError, isWorktree, previewBranch, refetch, refreshBranch],
  );
};

/** The branch of the folder that the tools use now. The page reads it once for all its file tabs. */
const CurrentFolderBranchContext = createContext<FolderBranch | null>(null);

type FolderFileTabProps = FileTabViewProps & { checkout: WorkspaceCheckoutRef };

/** A file tab of the folder that the tools use now. */
function CurrentFolderFileTab(
  props: FolderFileTabProps & {
    /** The saved session of the folder. The host then checks the session folder. */
    workspaceSession: WorkspaceSessionRefInput | undefined;
    onFileSaved: () => void;
  },
): ReactElement {
  const branch = use(CurrentFolderBranchContext);
  if (branch === null) throw new Error("A file tab needs the branch of the current folder.");
  return <FolderFileTabView {...props} branch={branch} />;
}

/**
 * A file tab of an earlier folder, such as the checkout of a new worktree draft. It keeps its own
 * branch and refresh, and the host cannot check it against the session folder.
 */
function OtherFolderFileTab({
  activeBranch,
  isSwitchingBranch,
  ...props
}: FolderFileTabProps & {
  activeBranch: GitCurrentBranch | null;
  isSwitchingBranch: boolean;
}): ReactElement {
  const queryClient = useQueryClient();
  const { checkout } = props;
  const { rootPath } = props.tab.file;
  const isWorktree = rootPath !== checkout.repoPath;
  const read = useWorkspaceSessionBranch({
    repo: checkout,
    workingDirectory: rootPath,
    isWorktree,
    isSwitchingBranch,
    activeBranch,
    visibility: windowReturnVisibility,
  });
  const branch = useFolderBranch(read, isWorktree, activeBranch);
  const { refreshBranch } = branch;
  const refreshFolder = useCallback(() => {
    refreshBranch();
    refreshFolderQueries(queryClient, checkout, rootPath);
  }, [checkout, queryClient, refreshBranch, rootPath]);
  return (
    <FolderFileTabView
      {...props}
      branch={branch}
      workspaceSession={undefined}
      onFileSaved={refreshFolder}
    />
  );
}

/**
 * Waits for the branch of the folder, so a save can check that the branch did not change. No project
 * has no branch.
 */
function FolderFileTabView({
  checkout,
  branch,
  ...props
}: FolderFileTabProps & {
  branch: FolderBranch;
  workspaceSession: WorkspaceSessionRefInput | undefined;
  onFileSaved: () => void;
}): ReactElement {
  if (!hasRepository(checkout)) return <FileTabView {...props} />;
  return (
    <BranchCheckedFileView
      label={props.tab.file.rootPath === checkout.repoPath ? "repository" : "worktree"}
      hasBranch={branch.hasBranch}
      isError={branch.isError}
      error={branch.error}
      onRetry={branch.retry}
    >
      <FileTabView {...props} branch={branch.previewBranch} requireBranch />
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

export function WorkspaceSessionReadModelNotice({
  runnerId,
}: {
  runnerId: string | null;
}): ReactElement | null {
  const { sessionReadModelLoadState, workspaceSessionRecordsError, reloadSessionReadModel } =
    useAgentSessionReadModelState(runnerId);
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
