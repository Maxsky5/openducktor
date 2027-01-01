import type { RunnerChoice } from "@openducktor/frontend-core/queries/runners";
import type { AgentChatDraftIdentity } from "@openducktor/frontend-core/drafts/agent-chat-draft-storage";
import { TransferButton } from "@/components/features/runners/runner-transfer-dialog";
import { RunnerHistoryUnavailable } from "@/components/features/runners/runner-history-unavailable";
import { isChildPanelKind } from "@/features/session-panels/panel-tab-kinds";
import { nativeRows } from "@/features/session-panels/session-child-rows";
import type { SessionNavigationRecovery } from "@openducktor/frontend-core/sessions/navigation/use-session-navigation-recovery";
import { ChatFileLinkProvider } from "@/components/features/agents/agent-chat/agent-chat-file-link-provider";
import type { ChatFileLinkOwner } from "@/components/features/agents/agent-chat/agent-chat-file-link-context";
import { ChatArtifactLinkProvider } from "@/components/features/agents/agent-chat/agent-chat-artifact-link-provider";
import type { ChatArtifactLinkOwner } from "@/components/features/agents/agent-chat/agent-chat-artifact-link-context";
import {
  type ComponentProps,
  memo,
  type ReactElement,
  type ReactNode,
  useCallback,
  useMemo,
  useRef,
} from "react";
import { AgentChatSurface } from "@/components/features/agents/agent-chat/agent-chat";
import {
  type PageToolDetails,
  PageToolDetailsProvider,
} from "@/features/session-panels/page-tool-details";
import { ComposerTerminalTargetProvider } from "@/components/features/agents/agent-chat/agent-chat-terminal-target";
import { AgentStudioHeader } from "@/components/features/agents/agent-studio-header";
import { SessionDetailsOverlay } from "@/components/features/agents/session-details-overlay";
import {
  openSessionDiffsPanel,
  summarizeDiffData,
} from "@/components/features/agents/session-details-data";
import type { SessionMcpControlProps } from "@/components/features/agents/session-mcp/session-mcp-control";
import { SessionRepoActions } from "@/components/features/repository-actions/session-repo-actions";
import { WorkflowRail } from "@/components/features/agents/agent-studio-header-workflow-rail";
import { SessionOpenInAction } from "@/components/features/agents/session-open-in-action";
import { SessionViewControls } from "@/components/features/agents/session-view-controls";
import type { GitDiffRefresh } from "@openducktor/frontend-core/git/contracts";
import {
  BottomPanelSplit,
  useNarrowWindow,
  type SessionPanelModel,
  SessionPanelSplit,
  type SessionPanelSplitIds,
  type SessionPanelSplitSizes,
  SessionPanelsRoot,
  type SessionPanelsModel,
} from "@/features/session-panels";
import type { ActiveWorkspace } from "@/types/state-slices";
import { AgentStudioRightPanelBridge } from "./agent-studio-right-panel-bridge";
import {
  AgentsPageModalContent,
  type AgentsPageModalContentModel,
} from "./agents-page-modal-content";
import {
  AgentsPageRightPanelRuntime,
  AgentsPageSelectedFileRefreshRuntime,
} from "./agents-page-right-panel-runtime";
import { AgentsPageShell } from "./agents-page-shell";
import {
  SessionViewShownActivity,
  WhileSessionViewShown,
} from "@/features/session-navigation/session-view-visibility";
import type {
  AgentStudioRightPanelBridgeModel,
  AgentStudioSelectedFileRefreshModel,
} from "./use-agent-studio-right-panel-bridge";
import { InlineStartup } from "@/features/session-startup/inline-session-startup";
import { FileTabView } from "@/features/file-tabs/file-tab-view";
import {
  type SessionFileContext,
  type SessionFileTabs,
  SessionFileTabsContext,
} from "@/features/file-tabs/session-file-tabs-context";
import {
  FileTabsLeaveDialog,
  type FileTabsLeaveController,
} from "@/features/file-tabs/use-file-tabs-leave-controller";
import {
  ArtifactCitationsContext,
  useTaskChatArtifactCitations,
} from "@/features/chat-citations/artifact-citations";

const PANEL_CONTAINMENT_STYLE = {
  contain: "layout paint",
} as const;
const BOTTOM_PANEL_SPLIT_IDS: SessionPanelSplitIds = {
  group: "agent-studio-terminal-layout",
  main: "agent-studio-workspace-panel",
  panel: "agent-studio-terminal-panel",
};
const RIGHT_PANEL_SPLIT_IDS: SessionPanelSplitIds = {
  group: "agent-studio-right-panel-layout",
  main: "agent-studio-chat-panel",
  panel: "agent-studio-right-panel",
};
const RIGHT_PANEL_SIZES: SessionPanelSplitSizes = {
  main: 63,
  mainMin: "35%",
  panel: 37,
  panelMin: "30%",
};

type AgentsPageWorkspaceProps = {
  hasSelectedTask: boolean;
  unavailableTaskId: string | null;
  headerContent: ReactNode;
  workflowContent: ReactNode;
  chatContent: ReactElement;
  rightPanelContent: ReactNode;
  panels: SessionPanelsModel;
  fileTabs: SessionFileTabs;
};

export type AgentsPageWorkspacePanesProps = Omit<
  AgentsPageWorkspaceProps,
  "hasSelectedTask" | "unavailableTaskId" | "panels" | "headerContent" | "fileTabs"
> & {
  rightPanel: Pick<SessionPanelModel, "presence" | "onSettled" | "onCollapsed"> &
    Partial<Pick<SessionPanelModel, "activeKind">>;
};

type AgentChatPaneProps = {
  chatModel: ComponentProps<typeof AgentChatSurface>["model"];
};

export const AgentsPageWorkspacePanes = memo(function AgentsPageWorkspacePanes({
  workflowContent,
  chatContent,
  rightPanelContent,
  rightPanel,
}: AgentsPageWorkspacePanesProps): ReactElement {
  const narrow = useNarrowWindow();
  const main = useMemo(
    () => (
      <>
        {workflowContent}
        <div
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
          style={PANEL_CONTAINMENT_STYLE}
        >
          <div className="min-h-0 flex-1 overflow-hidden" data-testid="agent-studio-chat-pane">
            {chatContent}
          </div>
        </div>
      </>
    ),
    [chatContent, workflowContent],
  );
  return (
    <SessionPanelSplit
      fillsGroup={narrow && isChildPanelKind(rightPanel.activeKind)}
      ids={RIGHT_PANEL_SPLIT_IDS}
      model={rightPanel}
      direction="horizontal"
      sizes={RIGHT_PANEL_SIZES}
      separatorLabel="Resize right panel"
      className="h-full min-h-0 overflow-hidden"
      mainClassName="flex h-full min-h-0 flex-col overflow-hidden"
      main={main}
      panel={rightPanelContent}
    />
  );
});

export const AgentsPageWorkspace = memo(function AgentsPageWorkspace({
  hasSelectedTask,
  unavailableTaskId,
  headerContent,
  workflowContent,
  chatContent,
  rightPanelContent,
  panels,
  fileTabs,
}: AgentsPageWorkspaceProps): ReactElement {
  if (unavailableTaskId) {
    return (
      <section
        role="alert"
        className="flex h-full min-h-0 flex-col items-center justify-center gap-2 bg-panel p-6 text-center"
      >
        <h2 className="text-lg font-semibold">This task is unavailable</h2>
        <p className="max-w-md text-sm text-muted-foreground">
          Task {unavailableTaskId} is no longer in this workspace. Select another session in the
          sidebar.
        </p>
      </section>
    );
  }
  if (!hasSelectedTask) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center border border-dashed border-input bg-card text-sm text-muted-foreground">
        Select a task session in the sidebar.
      </div>
    );
  }

  const workspacePanes = (
    <AgentsPageWorkspacePanes
      workflowContent={workflowContent}
      chatContent={chatContent}
      rightPanelContent={rightPanelContent}
      rightPanel={panels.right}
    />
  );
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {headerContent}
      <SessionFileTabsContext value={fileTabs}>
        <SessionPanelsRoot panels={panels}>
          <BottomPanelSplit
            ids={BOTTOM_PANEL_SPLIT_IDS}
            model={panels.bottom}
            className="min-h-0 flex-1 overflow-hidden"
            mainClassName="h-full min-h-0"
          >
            {workspacePanes}
          </BottomPanelSplit>
        </SessionPanelsRoot>
      </SessionFileTabsContext>
    </div>
  );
});

const MemoizedAgentChatPane = memo(function AgentChatPane({
  chatModel,
}: AgentChatPaneProps): ReactElement {
  return <AgentChatSurface model={chatModel} />;
});

export type AgentsPageLayoutModel = {
  owner: RunnerChoice;
  draftIdentity: AgentChatDraftIdentity | null;
  taskShortcuts?: ReactNode;
  chatFileLinkOwner: ChatFileLinkOwner;
  chatArtifactLinkOwner: ChatArtifactLinkOwner | null;
  activeWorkspace: ActiveWorkspace | null;
  navigationPersistenceError: Error | null;
  navigationPersistenceOperation: SessionNavigationRecovery["navigationPersistenceOperation"];
  isRetryingNavigationPersistence?: boolean;
  chatSettingsLoadError: Error | null;
  gitProviderContextLoadError: Error | null;
  onRetryNavigationPersistence: () => void;
  onRetryChatSettingsLoad: () => void;
  onRetryGitProviderContext: () => void;
  hasSelectedTask: boolean;
  unavailableTaskId: string | null;
  chatHeaderModel: ComponentProps<typeof AgentStudioHeader>["model"];
  sessionMcpControl?: SessionMcpControlProps | null | undefined;
  chatModel: ComponentProps<typeof AgentChatSurface>["model"];
  /** The folder of the files of the task, for the Files tab and the file tabs. */
  fileContext: SessionFileContext;
  fileTabsLeave: FileTabsLeaveController;
  rightPanelBridge: AgentStudioRightPanelBridgeModel | null;
  selectedFileRefresh: AgentStudioSelectedFileRefreshModel | null;
  modalContent: AgentsPageModalContentModel;
  panels: SessionPanelsModel;
  /** The tool call that the transcript shows in the right panel. */
  toolDetails: PageToolDetails;
};

type AgentsPageLayoutProps = {
  model: AgentsPageLayoutModel;
};

const EMPTY_PENDING_COUNTS: Record<string, number> = {};

/** The chat with the startup card of its task above its messages. */
function useChatModelWithStartup(
  chatModel: AgentsPageLayoutModel["chatModel"],
  { workspaceId, taskId }: AgentsPageLayoutModel["chatFileLinkOwner"],
  role: AgentsPageLayoutModel["chatHeaderModel"]["selectedRole"],
) {
  const { pendingFirstMessage, transcript } = chatModel.thread;
  const isExpected = pendingFirstMessage != null && transcript.session === null;
  const topContent = useMemo(
    () => (
      <InlineStartup scope={{ kind: "task", workspaceId, taskId, role }} isExpected={isExpected} />
    ),
    [workspaceId, taskId, role, isExpected],
  );
  return useMemo(
    () => ({ ...chatModel, thread: { ...chatModel.thread, topContent } }),
    [chatModel, topContent],
  );
}

function useTaskRepoActions(
  { activeWorkspace, chatFileLinkOwner, chatHeaderModel, panels }: AgentsPageLayoutModel,
  isOwnerShown: boolean,
) {
  const { taskId, canMove } = chatHeaderModel;
  const { runnerId } = chatFileLinkOwner;
  return useMemo(
    () =>
      activeWorkspace && (
        <>
          {taskId && canMove && (
            <TransferButton
              owner={{ kind: "task", taskId, workspaceId: activeWorkspace.workspaceId }}
            />
          )}
          {isOwnerShown && (
            <SessionRepoActions
              runnerId={runnerId}
              workspace={activeWorkspace}
              terminal={{
                startBlockedReason: panels.startBlockedReason,
                onRunAction: panels.runAction,
              }}
            />
          )}
        </>
      ),
    [
      activeWorkspace,
      taskId,
      canMove,
      isOwnerShown,
      panels.runAction,
      panels.startBlockedReason,
      runnerId,
    ],
  );
}

export const AgentsPageLayout = memo(function AgentsPageLayout({
  model,
}: AgentsPageLayoutProps): ReactElement {
  const {
    chatFileLinkOwner,
    chatArtifactLinkOwner,
    activeWorkspace,
    navigationPersistenceError,
    navigationPersistenceOperation,
    isRetryingNavigationPersistence,
    chatSettingsLoadError,
    gitProviderContextLoadError,
    onRetryNavigationPersistence,
    onRetryChatSettingsLoad,
    onRetryGitProviderContext,
    hasSelectedTask,
    owner,
    draftIdentity,
    unavailableTaskId,
    chatHeaderModel,
    sessionMcpControl,
    chatModel,
    fileContext,
    fileTabsLeave,
    rightPanelBridge,
    selectedFileRefresh,
    modalContent,
    panels,
    toolDetails,
  } = model;
  // The chat and the Artifacts tab share the citations of the task chat.
  const artifactCitations = useTaskChatArtifactCitations(
    chatArtifactLinkOwner,
    chatModel.composer?.delivery.citationOwnerKey ?? null,
  );
  const refreshWorktreeRef = useRef<GitDiffRefresh | null>(null);
  const refreshWorktreeAfterFileSave = useCallback((): void => {
    void refreshWorktreeRef.current?.("soft");
  }, []);
  const fileTabs = useMemo<SessionFileTabs>(
    () => ({
      context: fileContext,
      renderView: (props) => <FileTabView {...props} onFileSaved={refreshWorktreeAfterFileSave} />,
    }),
    [fileContext, refreshWorktreeAfterFileSave],
  );

  const buildToolsSnapshot = rightPanelBridge?.rightPanel.buildTools.buildToolsSnapshot;
  const openInContextMode = buildToolsSnapshot?.gitPanelContextMode ?? "worktree";
  const openInTargetPath = buildToolsSnapshot?.openInTarget.path ?? null;
  const openInDisabledReason = buildToolsSnapshot
    ? buildToolsSnapshot.openInTarget.disabledReason
    : "The task working directory is unavailable.";
  const handleOpenDiffs = useCallback(() => {
    openSessionDiffsPanel(panels);
  }, [panels]);
  const gitSummary = useMemo(
    () => summarizeDiffData(buildToolsSnapshot?.diffData),
    [buildToolsSnapshot?.diffData],
  );
  const transcriptMessages = chatModel.thread.transcript.session?.messages.items;
  const transcriptTarget = chatModel.thread.transcript.target;
  const subagentPendingApprovals =
    chatModel.thread.subagentPendingApprovalCountBySessionKey ?? EMPTY_PENDING_COUNTS;
  const subagentPendingQuestions =
    chatModel.thread.subagentPendingQuestionCountBySessionKey ?? EMPTY_PENDING_COUNTS;
  const subagents = useMemo(
    () =>
      nativeRows(transcriptMessages, transcriptTarget, {
        approvals: subagentPendingApprovals,
        questions: subagentPendingQuestions,
      }),
    [transcriptMessages, transcriptTarget, subagentPendingApprovals, subagentPendingQuestions],
  );
  const contextUsage = chatModel.composer?.activity.contextUsage ?? null;
  const sessionDetails = useMemo(
    () => ({
      workingDirectory: openInTargetPath,
      isWorktree: openInContextMode === "worktree",
      gitSummary,
      onOpenDiffs: handleOpenDiffs,
      subagents,
      externalSessionId:
        sessionMcpControl?.mode === "readonly" ? sessionMcpControl.session.externalSessionId : null,
      contextUsage,
      mcp: sessionMcpControl,
    }),
    [
      contextUsage,
      gitSummary,
      handleOpenDiffs,
      openInContextMode,
      openInTargetPath,
      sessionMcpControl,
      subagents,
    ],
  );
  const { runnerId } = chatFileLinkOwner;
  // The first start of the task keeps the chat that the user sent it from.
  const isOwnerShown = owner.ready || owner.isStarting;
  const repoActions = useTaskRepoActions(model, isOwnerShown);
  // Keep the header mounted directly under the session view so warm switches do not tear down or
  // remount its buttons, menus, and tooltips. Open overlays close via `useOnSessionViewHide`.
  const headerContent = useMemo(
    () => (
      <AgentStudioHeader
        model={chatHeaderModel}
        mcpControl={
          isOwnerShown ? (
            <SessionDetailsOverlay runnerId={owner.runnerId} {...sessionDetails} />
          ) : null
        }
        repoActions={repoActions}
        openIn={
          isOwnerShown && (
            <SessionOpenInAction
              runnerId={runnerId}
              contextMode={openInContextMode}
              targetPath={openInTargetPath}
              disabledReason={openInDisabledReason}
            />
          )
        }
        viewControls={
          isOwnerShown && (
            <SessionViewControls bottom={panels.bottomToggle} right={panels.rightToggle} />
          )
        }
      />
    ),
    [
      chatHeaderModel,
      runnerId,
      owner,
      isOwnerShown,
      sessionDetails,
      repoActions,
      openInContextMode,
      openInTargetPath,
      openInDisabledReason,
      panels.bottomToggle,
      panels.rightToggle,
    ],
  );
  const { workflowSteps, selectedRole, agentStudioReady, onWorkflowStepSelect } = chatHeaderModel;
  const workflowContent = useMemo(
    () => (
      <div className="@container/workflow min-w-0 shrink-0 overflow-x-auto border-b border-border bg-panel px-4 py-2">
        <WorkflowRail
          steps={workflowSteps}
          selectedStepId={workflowSteps.find((step) => step.role === selectedRole)?.id ?? null}
          disabled={!agentStudioReady}
          onStepSelect={(stepId) => {
            const step = workflowSteps.find((entry) => entry.id === stepId);
            if (step?.role) onWorkflowStepSelect(step.role, step.sessionValue);
          }}
        />
      </div>
    ),
    [workflowSteps, selectedRole, agentStudioReady, onWorkflowStepSelect],
  );
  const chatModelWithStartup = useChatModelWithStartup(
    chatModel,
    chatFileLinkOwner,
    chatHeaderModel.selectedRole,
  );
  const chatContent = useMemo(
    () => (
      <ChatFileLinkProvider owner={chatFileLinkOwner}>
        <ChatArtifactLinkProvider owner={chatArtifactLinkOwner}>
          <div className="flex h-full min-h-0 flex-col">
            <div className="min-h-0 flex-1">
              <MemoizedAgentChatPane chatModel={chatModelWithStartup} />
            </div>
          </div>
        </ChatArtifactLinkProvider>
      </ChatFileLinkProvider>
    ),
    [chatModelWithStartup, chatArtifactLinkOwner, chatFileLinkOwner],
  );
  const rightPanelContent = useMemo(
    () => (
      <AgentStudioRightPanelBridge
        model={rightPanelBridge}
        refreshWorktreeRef={refreshWorktreeRef}
      />
    ),
    [rightPanelBridge],
  );
  const workspaceContent = useMemo(
    () =>
      hasSelectedTask && !unavailableTaskId && !isOwnerShown && (owner.locked || draftIdentity) ? (
        <div className="flex h-full flex-col">
          {headerContent}
          {workflowContent}
          <RunnerHistoryUnavailable
            owner={owner}
            identity={draftIdentity}
            taskId={chatFileLinkOwner.taskId ?? null}
          />
        </div>
      ) : (
        <AgentsPageWorkspace
          hasSelectedTask={hasSelectedTask}
          unavailableTaskId={unavailableTaskId}
          headerContent={headerContent}
          workflowContent={workflowContent}
          chatContent={chatContent}
          rightPanelContent={rightPanelContent}
          panels={panels}
          fileTabs={fileTabs}
        />
      ),
    [
      chatContent,
      owner,
      isOwnerShown,
      draftIdentity,
      chatFileLinkOwner.taskId,
      fileTabs,
      hasSelectedTask,
      unavailableTaskId,
      headerContent,
      workflowContent,
      rightPanelContent,
      panels,
    ],
  );
  const modalContentElement = useMemo(
    () => <AgentsPageModalContent model={modalContent} />,
    [modalContent],
  );

  return (
    <ComposerTerminalTargetProvider>
      <PageToolDetailsProvider details={toolDetails}>
        <SessionViewShownActivity>{model.taskShortcuts}</SessionViewShownActivity>
        {!panels.right.isVisible && rightPanelBridge ? (
          <AgentsPageRightPanelRuntime
            {...rightPanelBridge.rightPanel}
            refreshWorktreeRef={refreshWorktreeRef}
            renderPanel={false}
          />
        ) : null}
        {selectedFileRefresh ? (
          <AgentsPageSelectedFileRefreshRuntime {...selectedFileRefresh} />
        ) : null}
        <WhileSessionViewShown>
          <FileTabsLeaveDialog
            dialog={fileTabsLeave.dialog}
            onShowFile={(file) => panels.files.open(file, { focus: true })}
          />
        </WhileSessionViewShown>
        <ArtifactCitationsContext value={artifactCitations}>
          <AgentsPageShell
            activeWorkspace={activeWorkspace}
            navigationPersistenceError={navigationPersistenceError}
            navigationPersistenceOperation={navigationPersistenceOperation}
            isRetryingNavigationPersistence={isRetryingNavigationPersistence ?? false}
            chatSettingsLoadError={chatSettingsLoadError}
            gitProviderContextLoadError={gitProviderContextLoadError}
            onRetryNavigationPersistence={onRetryNavigationPersistence}
            onRetryChatSettingsLoad={onRetryChatSettingsLoad}
            onRetryGitProviderContext={onRetryGitProviderContext}
            workspace={workspaceContent}
            modalContent={modalContentElement}
          />
        </ArtifactCitationsContext>
      </PageToolDetailsProvider>
    </ComposerTerminalTargetProvider>
  );
});
