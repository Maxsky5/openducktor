import type { RepositoryGitProviderContext, RuntimeDescriptor } from "@openducktor/contracts";
import { useWorkspaceStateContext } from "@/state/app-state-contexts";
import { useMemo } from "react";
import { useStableAgentSessionIdentity } from "@openducktor/frontend-core/lib/use-stable-agent-session-identity";
import { useAgentSessionReadModelStateContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { deriveSessionlessTaskTranscriptState } from "@openducktor/frontend-core/sessions/agent-orchestrator/transcript/session-transcript-state";
import { resolvePullRequestReviewAvailability } from "@openducktor/frontend-core/review/pull-request-review-availability";
import type { AgentStudioTaskQuickAction } from "@openducktor/frontend-core/sessions/start/agent-studio-quick-actions";
import { useMergedTaskTarget } from "@openducktor/frontend-core/tasks/board/use-merged-task-targets";
import type { RunSessionStartWorkflow } from "@openducktor/frontend-core/sessions/start/session-start-orchestration";
import { useAgentModelFavorites } from "@openducktor/frontend-core/sessions/model-selection/use-agent-model-favorites";
import type { AgentOperationsContextValue, RepoSettingsInput } from "@/types/state-slices";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { roleOptionsForTask } from "@/lib/agent-role-presentation";
import { buildRoleLabelByRole } from "./agents-page-view-model";
import { useAgentStudioChatComposer } from "./chat-composer/use-agent-studio-chat-composer";
import type { AgentStudioQueryUpdate as QueryUpdate } from "./query-sync/agent-studio-navigation";
import { buildAgentStudioSelectedSessionContext } from "./selected-session/selected-session-context";
import type { SelectAgentStudioSelection } from "./shell/agent-studio-selection-state";
import { useAgentStudioChatSettings } from "@openducktor/frontend-core/sessions/composer/use-agent-studio-chat-settings";
import { useAgentStudioArtifacts } from "./use-agent-studio-artifacts";
import { buildWorkflowModelContext } from "./use-agent-studio-page-model-builders";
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

export function useAgentStudioOrchestrationController({
  sideChats,
  activeWorkspaceId,
  runtimeDefinitions,
  repoSettings,
  gitProviderContext,
  gitProviderReadError,
  workspaceName,
  workspaceCheckout,
  selection,
  composer,
  actions,
}: UseAgentStudioOrchestrationControllerArgs) {
  const { activeWorkspace, saveAgentModelFavorites } = useWorkspaceStateContext();
  const agentModelFavoriteState = useAgentModelFavorites({
    runnerId: workspaceCheckout?.runnerId ?? null,
    saveAgentModelFavorites,
  });
  const { view } = selection;
  useAgentStudioArtifacts(
    activeWorkspaceId ? { workspaceId: activeWorkspaceId } : null,
    view.selectedTask,
  );
  const { sessionReadModelLoadState } = useAgentSessionReadModelStateContext(
    workspaceCheckout?.runnerId,
  );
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

  const chatComposer = useAgentStudioChatComposer({
    sideChats,
    activeWorkspaceId,
    workspaceCheckout,
    selectedSession: view.selectedSession,
    taskId: view.taskId,
    role: view.role,
    reusablePrompts,
    repoSettings,
    favoriteState: agentModelFavoriteState,
    updateAgentSessionModel,
  });
  const { runtimeReadiness, promptInput, modelControls } = chatComposer;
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

  const sessionActions = useAgentStudioSessionActions({
    activeWorkspaceId,
    workspace: activeWorkspace,
    taskId: view.taskId,
    role: view.role,
    launchActionId: view.launchActionId,
    selectedSession,
    runtimeDefinitions,
    selectedModelDescriptor: modelControls.selectedModelDescriptor ?? null,
    isSelectionCatalogLoading: chatComposer.isSelectionCatalogLoading,
    speedBlockedReason: chatComposer.speedBlockedReason,
    supportsAttachments: promptInput.support.supportsAttachments,
    sessionsForTask: view.sessionsForTask,
    selectedTask: view.selectedTask,
    agentStudioReady,
    assertCanPrepareSession: actions.assertCanPrepareSession,
    isActiveTaskReady: view.isTaskReady,
    selectionForNewSession: chatComposer.selectionForNewSession,
    reusablePrompts,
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
    modelControls.modelPicker,
    sessionActions.messageDelivery.handoff,
    workspaceCheckout,
  );
  const handoffModelControls = useMemo(
    () => ({ ...modelControls, modelPicker: handoffModelPicker }),
    [handoffModelPicker, modelControls],
  );
  const roleLabelByRole = useMemo(
    () => buildRoleLabelByRole(roleOptionsForTask(view.selectedTask)),
    [view.selectedTask],
  );
  const mergedTarget = useMergedTaskTarget(
    activeWorkspaceId ? { workspaceId: activeWorkspaceId } : null,
    view.selectedTask,
  );
  const { role, selectedTask, sessionsForTask } = view;
  const selectedSessionIdentity = useStableAgentSessionIdentity(selectedSession.identity);
  const workflow = useMemo(
    () =>
      buildWorkflowModelContext({
        selectedTask,
        sessionsForTask,
        selectedSessionIdentity,
        role,
        roleLabelByRole,
        gitProviderContext,
        gitProviderReadError,
        mergedTarget,
      }),
    [
      gitProviderContext,
      gitProviderReadError,
      mergedTarget,
      role,
      roleLabelByRole,
      selectedSessionIdentity,
      selectedTask,
      sessionsForTask,
    ],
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
          onSubmitQuestionAnswers: sessionActions.onSubmitQuestionAnswers,
          isSubmittingQuestionByRequestId: sessionActions.isSubmittingQuestionByRequestId,
          isSubmittingApprovalByRequestId: sessionActions.isSubmittingApprovalByRequestId,
          approvalReplyErrorByRequestId: sessionActions.approvalReplyErrorByRequestId,
          onReplyApproval: sessionActions.onReplyApproval,
        },
        workflow,
      }),
    [
      selectedSession,
      sessionActions.approvalReplyErrorByRequestId,
      sessionActions.isSubmittingApprovalByRequestId,
      sessionActions.isSubmittingQuestionByRequestId,
      sessionActions.onReplyApproval,
      sessionActions.onSubmitQuestionAnswers,
      view,
      workflow,
    ],
  );

  const artifactSummary = view.selectedTask?.artifactSummary;
  const artifactScope = useMemo(() => {
    if (!activeWorkspaceId || !view.taskId) return null;
    const scope = { workspaceId: activeWorkspaceId, taskId: view.taskId };
    return artifactSummary ? { ...scope, artifactSummary } : scope;
  }, [activeWorkspaceId, artifactSummary, view.taskId]);
  const {
    agentStudioHeaderModel,
    sessionMcpControl,
    taskExecutionDocumentPanelModel,
    agentChatModel,
  } = useAgentStudioPageModels({
    artifactScope,
    selectedSession: selectedSessionContext,
    sessionActions: {
      ...sessionActions,
      openTaskDetails: actions.openTaskDetails,
      runTaskQuickAction: actions.runTaskQuickAction,
      sendAgentMessage,
      stopAgentSession,
      loadAgentSessionHistory: actions.loadAgentSessionHistory,
    },
    composerInput: {
      promptInput,
      modelControls: handoffModelControls,
      contextUsage: chatComposer.selectedSessionContextUsage,
    },
    chatSettings,
    runtimeDefinitions,
    composer,
  });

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
    chatSettingsLoadError,
    retryChatSettingsLoad,
    humanReviewFeedbackModal: sessionActions.humanReviewFeedbackModal,
    sessionStartModal: sessionActions.sessionStartModal,
    agentStudioHeaderModel,
    sessionMcpControl,
    /** The page shell adds this action to the header while the git actions report a conflict. */
    gitConflictQuickAction: selectedSessionContext.workflow.gitConflictQuickAction,
    taskExecutionDocumentPanelModel,
    agentChatModel,
    pullRequestReview,
    startSessionRequest: sessionActions.startSessionRequest,
  };
}
import { useHandoffModelPicker } from "@/components/features/agents/agent-chat/use-handoff-model-picker";
