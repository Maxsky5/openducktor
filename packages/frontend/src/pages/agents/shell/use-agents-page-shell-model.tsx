import { useRunnerSelection, type RunnerChoice } from "@openducktor/frontend-core/queries/runners";
import type { AgentChatDraftIdentity } from "@openducktor/frontend-core/drafts/agent-chat-draft-storage";
import { currentBranchQueryOptions } from "@openducktor/frontend-core/queries/git";
import { useQuery } from "@tanstack/react-query";
import {
  useSessionChildTabs,
  type SessionChildTabs,
} from "@/features/session-panels/session-child-tabs";
import { useTaskRuntimeHandoff } from "@openducktor/frontend-core/sessions/send/use-task-runtime-handoff";
import { taskDraftSession } from "@openducktor/frontend-core/sessions/composer/agent-studio-chat-draft";
import { TaskSessionShortcuts } from "@/features/shortcuts/task-session-shortcuts";
import { type ResolvedTaskCard as TaskCard, roleDefaultPanel } from "@openducktor/workflows";
import type { BrowserTabOwner, WorkspaceRecord } from "@openducktor/contracts";
import { useBrowserPanelModel } from "@/features/browser";
import type { SessionNavigationRecovery } from "@openducktor/frontend-core/sessions/navigation/use-session-navigation-recovery";
import type { ChatFileLinkOwner } from "@/components/features/agents/agent-chat/agent-chat-file-link-context";
import type { ChatArtifactLinkOwner } from "@/components/features/agents/agent-chat/agent-chat-artifact-link-context";
import type { AgentStudioHeaderModel } from "@/components/features/agents/agent-studio-header.types";
import { useMemo, type ReactNode } from "react";
import {
  type SessionPanelOwner,
  type SessionPanelsModel,
  type ToolTabKind,
  useSessionPanels,
} from "@/features/session-panels";
import { useSessionStartWorkflowRunner } from "@openducktor/frontend-core/sessions/start/use-session-start-workflow-runner";
import { gitProviderReadError } from "@openducktor/frontend-core/review/git-provider-health";
import { useNotificationContext } from "@/state/notifications/notification-context";
import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  useAgentOperations,
  useTasksState,
  useWorkspaceBranchState,
} from "@/state/app-state-provider";
import { useAgentSessionSummaries } from "@openducktor/frontend-core/sessions/session-store-hooks";
import { useAgentStudioTerminals } from "../terminals/use-agent-studio-terminals";
import type { useAgentStudioOrchestrationController } from "../use-agent-studio-orchestration-controller";
import { useAgentsPageBuildTools } from "./use-agents-page-build-tools";
import type { AgentsPageModalContentModel } from "./agents-page-modal-content";
import { useAgentStudioGitConflictHeaderModel } from "./use-agent-studio-git-conflict-header-model";
import {
  type AgentStudioRightPanelBridgeModel,
  type AgentStudioSelectedFileRefreshModel,
  useAgentStudioRightPanelBridge,
} from "./use-agent-studio-right-panel-bridge";
import { useAgentStudioShellTaskActions } from "./use-agent-studio-shell-task-actions";
import { useAgentsPageOrchestrationShellModel } from "./use-agents-page-orchestration-shell-model";
import { useAgentsPageRouteSessionModel } from "./use-agents-page-route-session-model";
import { taskSessionFileContext } from "./task-session-file-context";
import type { SessionFileContext } from "@/features/file-tabs/session-file-tabs-context";
import type { FileTabsLeaveController } from "@/features/file-tabs/use-file-tabs-leave-controller";
import { useSessionViewActive } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import {
  type PageToolDetails,
  usePageToolDetails,
} from "@/features/session-panels/page-tool-details";

type AgentsPageShellModel = {
  owner: RunnerChoice;
  draftIdentity: AgentChatDraftIdentity | null;
  childTabs: SessionChildTabs;
  renderSideChat: ReturnType<typeof useAgentsPageOrchestrationShellModel>["renderSideChat"];
  sideChatController: ReturnType<typeof useAgentsPageOrchestrationShellModel>["sideChatController"];
  taskShortcuts?: ReactNode;
  chatFileLinkOwner: ChatFileLinkOwner;
  chatArtifactLinkOwner: ChatArtifactLinkOwner | null;
  activeWorkspace: ReturnType<typeof useWorkspaceBranchState>["activeWorkspace"];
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
  chatHeaderModel: AgentStudioHeaderModel;
  sessionMcpControl: ReturnType<typeof useAgentStudioOrchestrationController>["sessionMcpControl"];
  chatModel: ReturnType<typeof useAgentStudioOrchestrationController>["agentChatModel"];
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

function useSelectedTaskChat(
  activeWorkspace: AgentsPageShellModel["activeWorkspace"],
  view: ReturnType<typeof useAgentsPageRouteSessionModel>["selection"]["view"],
) {
  const { taskId, role, selectedTask, selectedSession } = view;
  const handoff = useTaskRuntimeHandoff(
    activeWorkspace && taskId && role
      ? {
          workspaceId: activeWorkspace.workspaceId,
          taskId,
          role,
        }
      : null,
    selectedSession.identity,
  );
  const childTabs = useSessionChildTabs(
    handoff?.chat ?? null,
    selectedSession.identity,
    selectedTask?.status === "closed",
    handoff?.links,
  );
  const { identity } = selectedSession;
  const first = handoff?.chat.first;
  const workspaceId = activeWorkspace?.workspaceId;
  const draftIdentity = useMemo(
    () => (workspaceId && identity ? { ...taskDraftSession(identity, first), workspaceId } : null),
    [first, identity, workspaceId],
  );
  return { childTabs, draftIdentity };
}

export function useAgentsPageShellModel(): AgentsPageShellModel {
  const isActive = useSessionViewActive();
  const { activeWorkspace } = useWorkspaceBranchState();
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;

  const {
    tasksAreCurrent,
    isForegroundLoadingTasks,
    tasks,
    syncPullRequests,
    linkMergedPullRequest,
    cancelLinkMergedPullRequest,
    detectingPullRequestTaskIds,
    linkingMergedPullRequestTaskId,
    pendingMergedPullRequest,
    setTaskTargetBranch,
  } = useTasksState();
  const {
    sendAgentMessage,
    continueInterruptedTurn,
    cancelUsageLimitAutoResume,
    stopAgentSession,
    loadAgentSessionHistory,
    updateAgentSessionModel,
    replyAgentApproval,
    answerAgentQuestion,
  } = useAgentOperations();
  const { sessionStartNotifications } = useNotificationContext();
  const runSessionStartWorkflow = useSessionStartWorkflowRunner({
    workspace: activeWorkspace,
    notifications: sessionStartNotifications,
  });
  const sessionSummaries = useAgentSessionSummaries();
  const sessions = useMemo(
    () =>
      activeWorkspaceId
        ? sessionSummaries.filter((session) => session.workspaceId === activeWorkspaceId)
        : [],
    [activeWorkspaceId, sessionSummaries],
  );

  const routeSession = useAgentsPageRouteSessionModel({
    activeWorkspaceId,
    workspace: activeWorkspace,
    tasks,
    tasksAreCurrent,
    isForegroundLoadingTasks,
    sessions,
  });
  const { navigationPersistenceError, retryNavigationPersistence, selection } = routeSession;

  const { workspaceCheckout, repository } = routeSession;
  const identity = selection.view.selectedSession.identity;
  const owner = useRunnerSelection(
    activeWorkspace,
    selection.view.selectedTask,
    identity?.runnerId,
  );
  const { allRuntimeDefinitions: runtimeDefinitions } = useRuntimeAvailabilityContext(
    owner.runnerId,
  );
  const workspaceRepoPath = workspaceCheckout?.repoPath ?? null;
  const { repoSettings, repoSettingsError, loadRepoSettings, gitProvider } = repository;
  const providerReadError = gitProviderReadError(gitProvider.error);
  const { data: activeBranch } = useQuery(currentBranchQueryOptions(workspaceCheckout));

  const taskActions = useAgentStudioShellTaskActions({
    selectedTask: selection.view.selectedTask,
    linkingMergedPullRequestTaskId,
    pendingMergedPullRequest,
    syncPullRequests,
    linkMergedPullRequest,
    cancelLinkMergedPullRequest,
  });

  const { childTabs, draftIdentity } = useSelectedTaskChat(activeWorkspace, selection.view);
  const agentOperations = useMemo(
    () => ({
      sendAgentMessage,
      continueInterruptedTurn,
      cancelUsageLimitAutoResume,
      stopAgentSession,
      loadAgentSessionHistory,
      updateAgentSessionModel,
      replyAgentApproval,
      answerAgentQuestion,
    }),
    [
      answerAgentQuestion,
      cancelUsageLimitAutoResume,
      continueInterruptedTurn,
      loadAgentSessionHistory,
      replyAgentApproval,
      sendAgentMessage,
      stopAgentSession,
      updateAgentSessionModel,
    ],
  );
  const {
    renderSideChat,
    sideChatController,
    orchestration,
    orchestrationSelection,
    handleResolveRebaseConflict,
  } = useAgentsPageOrchestrationShellModel({
    sideChats: childTabs.sideChats,
    activeWorkspaceId,
    runtimeDefinitions,
    repoSettings,
    gitProviderContext: gitProvider.context,
    gitProviderReadError: providerReadError,
    workspaceName: activeWorkspace?.workspaceName ?? null,
    workspaceCheckout,
    isForegroundLoadingTasks,
    routeSession,
    openTaskDetails: taskActions.openTaskDetails,
    runTaskQuickAction: taskActions.runTaskQuickAction,
    runSessionStartWorkflow,
    agentOperations,
  });
  const { terminals, taskOwner, browser } = useSelectedTaskTools(
    activeWorkspace,
    selection.view.selectedTask,
    selection.view.taskId,
    workspaceCheckout?.runnerId ?? null,
  );
  const { canShowPullRequestReview, hasLinkedPullRequest } = orchestration.pullRequestReview;
  const displayedSessionKey =
    orchestration.agentChatModel.thread.transcript.displayedSessionKey ?? null;
  const chatOwnerKey = displayedSessionKey ?? "";
  const toolDetails = usePageToolDetails(displayedSessionKey);
  const panels = useSessionPanels({
    children: childTabs,
    owner: taskOwner,
    selectionKey: orchestrationSelection.view.role ?? JSON.stringify(null),
    defaultRightSelection: defaultTaskPanel(orchestrationSelection.view),
    // CI Checks needs a linked pull request that the provider can review.
    unavailableKinds:
      canShowPullRequestReview && hasLinkedPullRequest ? NO_KINDS : WITHOUT_CI_CHECKS,
    terminals,
    browser,
    toolCallTab: toolDetails.toolCallTab,
  });
  const buildTools = useAgentsPageBuildTools({
    activeWorkspace,
    activeBranch: activeBranch ?? null,
    selectedView: orchestrationSelection.view,
    isDiffsActive: isActive && panels.right.activeKind === "diffs",
    isPanelOpen: isActive && isAnyPanelVisible(panels),
    repoSettings: orchestration.repoSettings,
    repoSettingsError,
    loadRepoSettings,
    onResolveGitConflict: handleResolveRebaseConflict,
  });
  const agentStudioHeaderModel = useAgentStudioGitConflictHeaderModel({
    headerModel: orchestration.agentStudioHeaderModel,
    gitConflictQuickAction: orchestration.gitConflictQuickAction,
    gitConflict: buildTools.gitActions.gitConflict,
    resolveGitConflict: buildTools.gitActions.askBuilderToResolveGitConflict,
    isPanelOpen: panels.right.isVisible,
  });

  // The snapshot changes with each diff refresh, so the context keeps its values instead.
  const { runnerId, rootPath, targetBranch, branchKey, unavailableReason } = taskSessionFileContext(
    buildTools.buildToolsSnapshot,
    workspaceCheckout,
  );
  const fileContext = useMemo<SessionFileContext>(
    () => ({ runnerId, rootPath, targetBranch, branchKey, unavailableReason }),
    [branchKey, rootPath, runnerId, targetBranch, unavailableReason],
  );
  const { rightPanelBridge, selectedFileRefresh } = useAgentStudioRightPanelBridge({
    activeWorkspace,
    buildTools,
    selection: orchestrationSelection,
    panel: panels.right,
    pullRequestReviewUnavailableReason: orchestration.pullRequestReview.unavailableReason,
    documentsModel: orchestration.taskExecutionDocumentPanelModel,
    fileContext,
    files: panels.files,
    setTaskTargetBranch,
    detectingPullRequestTaskIds,
    onDetectPullRequest: taskActions.onDetectPullRequest,
    gitProviderContext: gitProvider.context,
    gitProviderReadError: providerReadError,
  });

  const modalContent = useMemo<AgentsPageModalContentModel>(
    () => ({
      mergedPullRequestModal: taskActions.mergedPullRequestModal,
      humanReviewFeedbackModal: orchestration.humanReviewFeedbackModal,
      sessionStartModal: orchestration.sessionStartModal,
    }),
    [
      orchestration.humanReviewFeedbackModal,
      orchestration.sessionStartModal,
      taskActions.mergedPullRequestModal,
    ],
  );

  const openFile = panels.files.open;
  const chatFileLinkOwner = useMemo<ChatFileLinkOwner>(
    () => ({
      workspaceId: activeWorkspaceId,
      runnerId: workspaceCheckout?.runnerId ?? null,
      repoPath: workspaceRepoPath,
      taskId: selection.view.taskId || null,
      workingDirectory:
        orchestrationSelection.view.selectedSession.identity?.workingDirectory ?? null,
      ownerKey: chatOwnerKey,
      // A chat link keeps focus in the chat, so the user can keep reading.
      onSelectFile: (file) => openFile(file, { focus: false }),
    }),
    [
      activeWorkspaceId,
      workspaceCheckout?.runnerId,
      workspaceRepoPath,
      selection.view.taskId,
      orchestrationSelection.view.selectedSession.identity?.workingDirectory,
      chatOwnerKey,
      openFile,
    ],
  );

  const documentsModel = orchestration.taskExecutionDocumentPanelModel;
  const chatArtifactLinkOwner = useAgentStudioArtifactLinkOwner(
    documentsModel,
    chatOwnerKey,
    panels,
  );

  const taskSessions = useMemo(
    () => sessions.filter((session) => session.taskId === selection.view.taskId),
    [sessions, selection.view.taskId],
  );
  const taskShortcuts = useMemo(
    () => (
      <TaskSessionShortcuts
        task={selection.view.selectedTask}
        sessions={taskSessions}
        header={agentStudioHeaderModel}
      />
    ),
    [agentStudioHeaderModel, selection.view.selectedTask, taskSessions],
  );
  const hasSelectedTask = Boolean(selection.view.taskId);
  const unavailable = unavailableTaskId(selection.view, tasksAreCurrent, isForegroundLoadingTasks);
  return useMemo(
    () => ({
      owner,
      draftIdentity,
      childTabs,
      renderSideChat,
      sideChatController,
      taskShortcuts,
      activeWorkspace,
      navigationPersistenceError,
      navigationPersistenceOperation: routeSession.navigationPersistenceOperation,
      isRetryingNavigationPersistence: routeSession.isRetryingNavigationPersistence,
      chatSettingsLoadError: orchestration.chatSettingsLoadError,
      gitProviderContextLoadError: gitProvider.error,
      onRetryNavigationPersistence: retryNavigationPersistence,
      onRetryChatSettingsLoad: orchestration.retryChatSettingsLoad,
      onRetryGitProviderContext: gitProvider.retry,
      hasSelectedTask,
      unavailableTaskId: unavailable,
      chatHeaderModel: agentStudioHeaderModel,
      sessionMcpControl: orchestration.sessionMcpControl,
      chatModel: orchestration.agentChatModel,
      chatFileLinkOwner,
      chatArtifactLinkOwner,
      fileContext,
      fileTabsLeave: routeSession.fileTabsLeave,
      rightPanelBridge,
      selectedFileRefresh,
      modalContent,
      panels,
      toolDetails,
    }),
    [
      activeWorkspace,
      agentStudioHeaderModel,
      chatArtifactLinkOwner,
      chatFileLinkOwner,
      childTabs,
      draftIdentity,
      fileContext,
      gitProvider.error,
      gitProvider.retry,
      hasSelectedTask,
      modalContent,
      navigationPersistenceError,
      orchestration.agentChatModel,
      orchestration.chatSettingsLoadError,
      orchestration.retryChatSettingsLoad,
      orchestration.sessionMcpControl,
      owner,
      panels,
      renderSideChat,
      retryNavigationPersistence,
      rightPanelBridge,
      routeSession.fileTabsLeave,
      routeSession.isRetryingNavigationPersistence,
      routeSession.navigationPersistenceOperation,
      selectedFileRefresh,
      sideChatController,
      taskShortcuts,
      toolDetails,
      unavailable,
    ],
  );
}

function defaultTaskPanel({
  selectedTask,
  role,
}: ReturnType<typeof useAgentsPageRouteSessionModel>["selection"]["view"]) {
  return selectedTask && role ? roleDefaultPanel(role, selectedTask.taskWorkflow) : undefined;
}

/** The terminals, panel owner, and browser tabs of the selected task. */
const useSelectedTaskTools = (
  activeWorkspace: WorkspaceRecord | null,
  selectedTask: TaskCard | null,
  taskId: string,
  runnerId: string | null,
) => {
  const workspaceId = activeWorkspace?.workspaceId ?? null;
  const terminals = useAgentStudioTerminals({
    workspace: activeWorkspace,
    taskId: taskId || null,
    task: selectedTask,
  });
  // The panels and the browser tabs share one task owner.
  const taskOwner = useMemo<(SessionPanelOwner & BrowserTabOwner) | null>(
    () => (workspaceId && taskId ? { kind: "task", workspaceId, taskId } : null),
    [workspaceId, taskId],
  );
  const browser = useBrowserPanelModel(taskOwner, runnerId);
  return { terminals, taskOwner, browser };
};

/** A New tab of either panel can search the files of the worktree, so either panel needs it. */
const isAnyPanelVisible = (panels: SessionPanelsModel): boolean =>
  panels.right.isVisible || panels.bottom.isVisible;

const NO_KINDS: ReadonlySet<ToolTabKind> = new Set();
const WITHOUT_CI_CHECKS: ReadonlySet<ToolTabKind> = new Set(["ci_checks"]);

function useAgentStudioArtifactLinkOwner(
  documentsModel: ReturnType<
    typeof useAgentStudioOrchestrationController
  >["taskExecutionDocumentPanelModel"],
  ownerKey: string,
  panels: SessionPanelsModel,
) {
  const chatArtifactLinkOwner = useMemo<ChatArtifactLinkOwner | null>(
    () =>
      documentsModel
        ? {
            workspaceId: documentsModel.workspaceId,
            taskId: documentsModel.taskId,
            ownerKey: ownerKey,
            showArtifact: (artifact) => {
              documentsModel.onSelectionChange(artifact);
              panels.right.onPick("document");
              if (panels.rightToggle && !panels.rightToggle.isOpen) {
                panels.rightToggle.onToggle();
              }
            },
          }
        : null,
    [documentsModel, ownerKey, panels],
  );
  return chatArtifactLinkOwner;
}

function unavailableTaskId(
  view: ReturnType<typeof useAgentsPageRouteSessionModel>["selection"]["view"],
  tasksAreCurrent: boolean,
  isLoading: boolean,
): string | null {
  return tasksAreCurrent && !isLoading && !view.selectedTask ? view.taskId || null : null;
}
