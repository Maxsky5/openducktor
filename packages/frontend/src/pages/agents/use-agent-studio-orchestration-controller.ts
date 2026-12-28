import type {
  ChatSettings,
  GitBranch,
  RepositoryGitProviderContext,
  RuntimeDescriptor,
} from "@openducktor/contracts";
import { useMemo } from "react";
import { useAgentSessionReadModelStateContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { deriveSessionlessTaskTranscriptState } from "@openducktor/frontend-core/sessions/agent-orchestrator/transcript/session-transcript-state";
import { resolvePullRequestReviewAvailability } from "@openducktor/frontend-core/review/pull-request-review-availability";
import type { SessionStartModalModel } from "@openducktor/frontend-core/sessions/start/session-start-modal-model";
import type { AgentStudioTaskQuickAction } from "@openducktor/frontend-core/sessions/start/agent-studio-quick-actions";
import { useMergedTaskTarget } from "@openducktor/frontend-core/tasks/board/use-merged-task-targets";
import type { HumanReviewFeedbackModalModel } from "@openducktor/frontend-core/tasks/workflow/human-review-feedback-types";
import type { RunSessionStartWorkflow } from "@openducktor/frontend-core/sessions/start/session-start-orchestration";
import { useWorkspaceStateContext } from "@/state/app-state-contexts";
import { useAgentModelFavorites } from "@openducktor/frontend-core/sessions/model-selection/use-agent-model-favorites";
import type { AgentOperationsContextValue, RepoSettingsInput } from "@/types/state-slices";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import type { TaskArtifactsProps } from "@/components/features/task-artifacts/task-artifacts";
import { roleOptionsForTask } from "@/lib/agent-role-presentation";
import { buildRoleLabelByRole } from "./agents-page-view-model";
import { useAgentStudioChatComposer } from "./chat-composer/use-agent-studio-chat-composer";
import type { AgentStudioQueryUpdate as QueryUpdate } from "./query-sync/agent-studio-navigation";
import type { AgentStudioSelectedSessionContext } from "./selected-session/selected-session-context";
import { buildAgentStudioSelectedSessionContext } from "./selected-session/selected-session-context";
import type { SelectAgentStudioSelection } from "./shell/agent-studio-selection-state";
import { useAgentStudioChatSettings } from "@openducktor/frontend-core/sessions/composer/use-agent-studio-chat-settings";
import { useAgentStudioArtifacts } from "./use-agent-studio-artifacts";
import { useAgentStudioPageModels } from "./use-agent-studio-page-models";
import type { AgentStudioSelectionControllerResult } from "./use-agent-studio-selection-controller";
import { useAgentStudioSessionActions } from "./use-agent-studio-session-actions";

export type AgentStudioOrchestrationSelectionContext = AgentStudioSelectionControllerResult;

type AgentStudioOrchestrationComposerContext = Parameters<
  typeof useAgentStudioPageModels
>[0]["composer"];

type AgentStudioOrchestrationActionsContext = {
  scheduleQueryUpdate: (updates: QueryUpdate) => void;
  selectAgentStudioSelection: SelectAgentStudioSelection;
  openTaskDetails: () => void;
  runTaskQuickAction: (action: AgentStudioTaskQuickAction) => void;
  runSessionStartWorkflow: RunSessionStartWorkflow;
  sendAgentMessage: AgentOperationsContextValue["sendAgentMessage"];
  assertCanPrepareSession: Parameters<
    typeof useAgentStudioSessionActions
  >[0]["assertCanPrepareSession"];
  continueInterruptedTurn: AgentOperationsContextValue["continueInterruptedTurn"];
  cancelUsageLimitAutoResume: AgentOperationsContextValue["cancelUsageLimitAutoResume"];
  stopAgentSession: AgentOperationsContextValue["stopAgentSession"];
  loadAgentSessionHistory: AgentOperationsContextValue["loadAgentSessionHistory"];
  updateAgentSessionModel: AgentOperationsContextValue["updateAgentSessionModel"];
  replyAgentApproval: AgentOperationsContextValue["replyAgentApproval"];
  answerAgentQuestion: AgentOperationsContextValue["answerAgentQuestion"];
};
type UseAgentStudioOrchestrationControllerArgs = {
  sideChats?: import("@openducktor/frontend-core/sessions/side-chats").SideChatScope | undefined;
  activeWorkspaceId: string | null;
  branches: GitBranch[];
  runtimeDefinitions: RuntimeDescriptor[];
  repoSettings: RepoSettingsInput | null;
  gitProviderContext: RepositoryGitProviderContext | undefined;
  gitProviderReadError: string | null;
  workspaceName: string | null;
  workspaceCheckout: WorkspaceCheckoutRef | null;
  selection: AgentStudioOrchestrationSelectionContext;
  composer: AgentStudioOrchestrationComposerContext;
  actions: AgentStudioOrchestrationActionsContext;
};

type UseAgentStudioOrchestrationControllerResult = {
  repoSettings: RepoSettingsInput | null;
  chatSettingsLoadError: Error | null;
  retryChatSettingsLoad: () => void;
  humanReviewFeedbackModal: HumanReviewFeedbackModalModel | null;
  sessionStartModal: SessionStartModalModel | null;
  agentStudioHeaderModel: ReturnType<typeof useAgentStudioPageModels>["agentStudioHeaderModel"];
  sessionMcpControl: ReturnType<typeof useAgentStudioPageModels>["sessionMcpControl"];
  /** The page shell adds this action to the header while the git actions report a conflict. */
  gitConflictQuickAction: AgentStudioSelectedSessionContext["workflow"]["gitConflictQuickAction"];
  taskExecutionDocumentPanelModel: ReturnType<
    typeof useAgentStudioPageModels
  >["taskExecutionDocumentPanelModel"];
  agentChatModel: ReturnType<typeof useAgentStudioPageModels>["agentChatModel"];
  pullRequestReview: ReturnType<typeof resolvePullRequestReviewAvailability>;
  startSessionRequest: ReturnType<typeof useAgentStudioSessionActions>["startSessionRequest"];
};

type AgentStudioPageModelsSessionActionsContext = Parameters<
  typeof useAgentStudioPageModels
>[0]["sessionActions"];

type AgentStudioPageModelsModelSelectionContext = Pick<
  ReturnType<typeof useAgentStudioChatComposer>,
  | "selectedModelSelection"
  | "speed"
  | "selectedModelDescriptor"
  | "isSelectionCatalogLoading"
  | "supportsProfiles"
  | "supportsAttachments"
  | "supportsSlashCommands"
  | "supportsFileSearch"
  | "supportsSkillReferences"
  | "supportsSubagentReferences"
  | "slashCommandCatalog"
  | "slashCommands"
  | "slashCommandsError"
  | "isSlashCommandsLoading"
  | "isMcpPromptsLoading"
  | "skillCatalog"
  | "skills"
  | "skillsError"
  | "isSkillsLoading"
  | "subagentCatalog"
  | "subagents"
  | "subagentsError"
  | "isSubagentsLoading"
  | "retrySlashCommands"
  | "retrySkills"
  | "retrySubagents"
  | "onCatalogMenuOpen"
  | "searchFiles"
  | "agentProfileOptions"
  | "modelPicker"
  | "variantOptions"
  | "selectedSessionContextUsage"
  | "handleSelectAgentProfile"
  | "handleSelectVariant"
>;

type BuildAgentStudioPageModelsArgsInput = {
  selectedSession: AgentStudioSelectedSessionContext;
  sessionActions: AgentStudioPageModelsSessionActionsContext;
  modelSelection: AgentStudioPageModelsModelSelectionContext;
  chatSettings: ChatSettings | null;
  runtimeDefinitions: RuntimeDescriptor[];
  composer: AgentStudioOrchestrationComposerContext;
};

export const buildAgentStudioPageModelsArgs = ({
  selectedSession,
  sessionActions,
  modelSelection,
  chatSettings,
  runtimeDefinitions,
  composer,
}: BuildAgentStudioPageModelsArgsInput): Parameters<typeof useAgentStudioPageModels>[0] => {
  const {
    handleSelectAgentProfile,
    handleSelectVariant,
    agentProfileOptions,
    ...restOfModelSelection
  } = modelSelection;

  return {
    selectedSession,
    sessionActions,
    chatSettings,
    runtimeDefinitions,
    modelSelection: {
      ...restOfModelSelection,
      agentOptions: agentProfileOptions,
      onSelectAgent: handleSelectAgentProfile,
      onSelectVariant: handleSelectVariant,
    },
    composer,
  };
};

export function useAgentStudioOrchestrationController({
  sideChats,
  activeWorkspaceId,
  branches,
  runtimeDefinitions,
  repoSettings,
  gitProviderContext,
  gitProviderReadError,
  workspaceName,
  workspaceCheckout,
  selection,
  composer,
  actions,
}: UseAgentStudioOrchestrationControllerArgs): UseAgentStudioOrchestrationControllerResult {
  const { saveAgentModelFavorites } = useWorkspaceStateContext();
  const agentModelFavoriteState = useAgentModelFavorites({ saveAgentModelFavorites });
  const { view } = selection;
  useAgentStudioArtifacts(
    activeWorkspaceId ? { workspaceId: activeWorkspaceId } : null,
    view.selectedTask,
  );
  const { sessionReadModelLoadState } = useAgentSessionReadModelStateContext();
  const {
    scheduleQueryUpdate,
    runSessionStartWorkflow,
    sendAgentMessage,
    continueInterruptedTurn,
    cancelUsageLimitAutoResume,
    stopAgentSession,
    updateAgentSessionModel,
    replyAgentApproval,
    answerAgentQuestion,
    selectAgentStudioSelection,
  } = actions;
  const { chatSettings, reusablePrompts, chatSettingsLoadError, retryChatSettingsLoad } =
    useAgentStudioChatSettings({ workspaceName });

  const {
    runtimeReadiness,
    selectionForNewSession,
    selectedModelSelection,
    speed,
    speedBlockedReason,
    selectedModelDescriptor,
    isSelectionCatalogLoading,
    supportsProfiles,
    supportsAttachments,
    supportsSlashCommands,
    supportsFileSearch,
    supportsSkillReferences,
    supportsSubagentReferences,
    slashCommandCatalog,
    slashCommands,
    slashCommandsError,
    isSlashCommandsLoading,
    isMcpPromptsLoading,
    skillCatalog,
    skills,
    skillsError,
    isSkillsLoading,
    subagentCatalog,
    subagents,
    subagentsError,
    isSubagentsLoading,
    retrySlashCommands,
    retrySkills,
    retrySubagents,
    onCatalogMenuOpen,
    searchFiles,
    agentProfileOptions,
    modelPicker,
    variantOptions,
    selectedSessionContextUsage,
    handleSelectAgentProfile,
    handleSelectVariant,
  } = useAgentStudioChatComposer({
    sideChats,
    workspaceCheckout,
    selectedSession: view.selectedSession,
    role: view.role,
    reusablePrompts,
    repoSettings,
    favoriteState: agentModelFavoriteState,
    updateAgentSessionModel,
  });
  const selectedSession = useMemo(
    () =>
      view.selectedSession.identity === null &&
      view.selectedTask !== null &&
      selection.routeSessionResolution.kind === "none"
        ? {
            ...view.selectedSession,
            runtimeReadiness,
            transcriptState: deriveSessionlessTaskTranscriptState({
              readModelLoadState: sessionReadModelLoadState,
              runtimeReadinessState: runtimeReadiness.state,
            }),
          }
        : view.selectedSession,
    [
      runtimeReadiness,
      selection.routeSessionResolution.kind,
      sessionReadModelLoadState,
      view.selectedSession,
      view.selectedTask,
    ],
  );
  const agentStudioReady = selectedSession.runtimeReadiness.state === "ready";

  const {
    isStarting,
    sessionStartModal,
    humanReviewFeedbackModal,
    startSessionRequest,
    isSubmittingQuestionByRequestId,
    isSubmittingApprovalByRequestId,
    approvalReplyErrorByRequestId,
    isSessionWorking,
    isWaitingInput,
    messageDelivery,
    draftMcpOverrides,
    onChangeDraftMcpOverrides,
    sessionMentionScope,
    canUseKickoffPrompt,
    kickoffLabel,
    canStopSession,
    canResumeSession,
    isResumingSession,
    resumeSessionError,
    persistentResumeError,
    onResumeSession,
    onCancelAutoResume,
    startLaunchKickoff,
    onSubmitQuestionAnswers,
    onReplyApproval,
    handleWorkflowStepSelect,
    handleSessionSelectionChange,
    handlePrepareMessageFirstSession,
    handleQuickAction,
  } = useAgentStudioSessionActions({
    activeWorkspaceId,
    branches,
    favoriteState: agentModelFavoriteState,
    taskId: view.taskId,
    role: view.role,
    launchActionId: view.launchActionId,
    selectedSession,
    runtimeDefinitions,
    selectedModelDescriptor,
    isSelectionCatalogLoading,
    speedBlockedReason,
    supportsAttachments,
    sessionsForTask: view.sessionsForTask,
    selectedTask: view.selectedTask,
    agentStudioReady,
    assertCanPrepareSession: actions.assertCanPrepareSession,
    isActiveTaskReady: view.isTaskReady,
    selectionForNewSession,
    reusablePrompts,
    repoSettings,
    workspaceCheckout,
    runSessionStartWorkflow,
    sendAgentMessage,
    continueInterruptedTurn,
    cancelUsageLimitAutoResume,
    replyAgentApproval,
    answerAgentQuestion,
    scheduleQueryUpdate,
    selectAgentStudioSelection,
  });

  const handoffModelPicker = useHandoffModelPicker(
    modelPicker,
    messageDelivery.handoff,
    workspaceCheckout,
  );
  const roleLabelByRole = useMemo(
    () => buildRoleLabelByRole(roleOptionsForTask(view.selectedTask)),
    [view.selectedTask],
  );
  const mergedTarget = useMergedTaskTarget(
    activeWorkspaceId ? { workspaceId: activeWorkspaceId } : null,
    view.selectedTask,
  );
  const selectedSessionContext = useMemo(
    () =>
      buildAgentStudioSelectedSessionContext({
        taskId: view.taskId,
        role: view.role,
        selectedTask: view.selectedTask,
        sessionsForTask: view.sessionsForTask,
        selectedSession,
        sessionActions: {
          onSubmitQuestionAnswers,
          isSubmittingQuestionByRequestId,
          isSubmittingApprovalByRequestId,
          approvalReplyErrorByRequestId,
          onReplyApproval,
        },
        roleLabelByRole,
        gitProviderContext,
        gitProviderReadError,
        mergedTarget,
      }),
    [
      approvalReplyErrorByRequestId,
      gitProviderContext,
      gitProviderReadError,
      mergedTarget,
      isSubmittingApprovalByRequestId,
      isSubmittingQuestionByRequestId,
      onReplyApproval,
      onSubmitQuestionAnswers,
      roleLabelByRole,
      selectedSession,
      view,
    ],
  );

  const pageModelsArgs = buildAgentStudioPageModelsArgs({
    selectedSession: selectedSessionContext,
    sessionActions: {
      openTaskDetails: actions.openTaskDetails,
      runTaskQuickAction: actions.runTaskQuickAction,
      isStarting,
      isSessionWorking,
      isWaitingInput,
      messageDelivery,
      draftMcpOverrides,
      onChangeDraftMcpOverrides,
      sessionMentionScope,
      canUseKickoffPrompt,
      kickoffLabel,
      canStopSession,
      canResumeSession,
      isResumingSession,
      resumeSessionError,
      persistentResumeError,
      onResumeSession,
      onCancelAutoResume,
      startLaunchKickoff,
      sendAgentMessage: actions.sendAgentMessage,
      handleWorkflowStepSelect,
      handleSessionSelectionChange,
      handlePrepareMessageFirstSession,
      handleQuickAction,
      stopAgentSession,
      loadAgentSessionHistory: actions.loadAgentSessionHistory,
    },
    modelSelection: {
      selectedModelSelection,
      speed,
      selectedModelDescriptor,
      isSelectionCatalogLoading,
      supportsProfiles: supportsProfiles ?? true,
      supportsAttachments,
      supportsSlashCommands,
      supportsFileSearch,
      supportsSkillReferences,
      supportsSubagentReferences,
      slashCommandCatalog,
      slashCommands,
      slashCommandsError,
      isSlashCommandsLoading,
      isMcpPromptsLoading,
      skillCatalog,
      skills,
      skillsError,
      isSkillsLoading,
      subagentCatalog,
      subagents,
      subagentsError,
      isSubagentsLoading,
      retrySlashCommands,
      retrySkills,
      retrySubagents,
      onCatalogMenuOpen,
      searchFiles,
      agentProfileOptions,
      modelPicker: handoffModelPicker,
      variantOptions,
      selectedSessionContextUsage,
      handleSelectAgentProfile,
      handleSelectVariant,
    },
    chatSettings,
    runtimeDefinitions,
    composer,
  });

  const selectedTaskArtifactSummary = view.selectedTask?.artifactSummary;
  const artifactScope = useMemo<TaskArtifactsProps | null>(() => {
    if (!activeWorkspaceId || !view.taskId) return null;
    if (selectedTaskArtifactSummary === undefined) {
      return { workspaceId: activeWorkspaceId, taskId: view.taskId };
    }
    return {
      workspaceId: activeWorkspaceId,
      taskId: view.taskId,
      artifactSummary: selectedTaskArtifactSummary,
    };
  }, [activeWorkspaceId, selectedTaskArtifactSummary, view.taskId]);
  const {
    agentStudioHeaderModel,
    sessionMcpControl,
    taskExecutionDocumentPanelModel,
    agentChatModel,
  } = useAgentStudioPageModels({ ...pageModelsArgs, artifactScope });

  const linkedPullRequest = view.selectedTask?.pullRequest;
  const pullRequestReview = useMemo(
    () =>
      resolvePullRequestReviewAvailability({
        gitProviderContext,
        gitProviderReadError,
        linkedPullRequest,
      }),
    [gitProviderContext, gitProviderReadError, linkedPullRequest],
  );

  return {
    repoSettings,
    chatSettingsLoadError,
    retryChatSettingsLoad,
    humanReviewFeedbackModal,
    sessionStartModal,
    agentStudioHeaderModel,
    sessionMcpControl,
    gitConflictQuickAction: selectedSessionContext.workflow.gitConflictQuickAction,
    taskExecutionDocumentPanelModel,
    agentChatModel,
    pullRequestReview,
    startSessionRequest,
  };
}
import { useHandoffModelPicker } from "@/components/features/agents/agent-chat/use-handoff-model-picker";
