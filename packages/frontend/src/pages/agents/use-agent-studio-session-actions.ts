import {
  type SessionMentionScope,
  useSessionMentionScope,
} from "@openducktor/frontend-core/sessions/composer/session-mentions";
import type { SessionCreateOption } from "./agents-page-session-tabs";
import type { AgentChatSend } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import { useAgentChatSend } from "@openducktor/frontend-core/sessions/send/use-agent-chat-send";
import { useStableAgentSessionIdentity } from "@openducktor/frontend-core/lib/use-stable-agent-session-identity";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import {
  getAgentSessionActivityStateFromSession,
  isAgentSessionActivityWorking,
} from "@openducktor/frontend-core/lib/agent-session-activity-state";
import type {
  GitBranch,
  ReusablePrompt,
  RuntimeApprovalReplyOutcome,
  RuntimeDescriptor,
} from "@openducktor/contracts";
import type { AgentModelCatalog, AgentModelSelection } from "@openducktor/core";
import type { SessionMcpServerOverrides } from "@openducktor/contracts";
import { useCallback, useState } from "react";
import { useAgentStudioRuntimeHandoff } from "./session-actions/use-agent-studio-runtime-handoff";
import type { SessionStartModalModel } from "@openducktor/frontend-core/sessions/start/session-start-modal-model";
import { hasSettledLatestTurn } from "@openducktor/frontend-core/lib/agent-session-interrupted-turn";
import {
  isRoleAvailableForTask,
  type WorkflowLaunchActionId as SessionLaunchActionId,
  type WorkflowRoleId as AgentRole,
  type ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";
import { useInterruptedTurnResume } from "@openducktor/frontend-core/sessions/session-view/use-interrupted-turn-resume";
import { useAgentSessionApprovalActions } from "@openducktor/frontend-core/sessions/pending-input/use-agent-session-approval-actions";
import { useAgentSessionQuestionActions } from "@openducktor/frontend-core/sessions/pending-input/use-agent-session-question-actions";
import type { HumanReviewFeedbackModalModel } from "@openducktor/frontend-core/tasks/workflow/human-review-feedback-types";
import type {
  RunSessionStartWorkflow,
  SessionStartLaunchRequest,
} from "@openducktor/frontend-core/sessions/start/session-start-orchestration";
import type { SessionStartWorkflowResult } from "@openducktor/frontend-core/sessions/start/session-start-workflow";
import type { AgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import type {
  AgentApprovalRequest,
  AgentQuestionRequest,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentOperationsContextValue, RepoSettingsInput } from "@/types/state-slices";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import type { AgentStudioSessionQuickActionOption } from "@openducktor/frontend-core/sessions/start/agent-studio-quick-actions";
import type { AgentStudioQueryUpdate as QueryUpdate } from "./query-sync/agent-studio-navigation";
import type { AgentStudioSelectedSessionState } from "./selected-session/selected-session-state";
import { deriveAgentStudioSessionActionState } from "./session-actions/agent-studio-session-action-state";
import { useAgentStudioSelectionActions } from "./session-actions/use-agent-studio-selection-actions";
import { useAgentStudioSendTarget } from "./session-actions/use-agent-studio-send-target";
import {
  canStartAgentStudioSessionRole,
  canUseAgentStudioKickoffPrompt,
} from "./session-start/agent-studio-session-start-availability";
import { useAgentStudioSessionStartFlow } from "./session-start/use-agent-studio-session-start-flow";
import type { SelectAgentStudioSelection } from "./shell/agent-studio-selection-state";

const EMPTY_PENDING_APPROVAL_REQUESTS = Object.freeze(new Array<AgentApprovalRequest>());
const EMPTY_PENDING_QUESTION_REQUESTS = Object.freeze(new Array<AgentQuestionRequest>());

type UseAgentStudioSessionActionsArgs = {
  activeWorkspaceId: string | null;
  branches?: GitBranch[];
  favoriteState: SessionStartModalModel["favoriteState"];
  taskId: string;
  role: AgentRole | null;
  launchActionId: SessionLaunchActionId | null;
  selectedSession: AgentStudioSelectedSessionState;
  runtimeDefinitions: RuntimeDescriptor[];
  selectedModelDescriptor?: AgentModelCatalog["models"][number] | null;
  isSelectionCatalogLoading: boolean;
  speedBlockedReason?: string | null;
  supportsAttachments: boolean;
  sessionsForTask: AgentSessionSummary[];
  selectedTask: TaskCard | null;
  assertCanPrepareSession: Parameters<
    typeof useAgentStudioSendTarget
  >[0]["assertCanPrepareSession"];
  agentStudioReady: boolean;
  isActiveTaskReady: boolean;
  selectionForNewSession: AgentModelSelection | null;
  reusablePrompts: ReusablePrompt[];
  repoSettings: RepoSettingsInput | null;
  workspaceCheckout: WorkspaceCheckoutRef | null;
  runSessionStartWorkflow: RunSessionStartWorkflow;
  sendAgentMessage: AgentOperationsContextValue["sendAgentMessage"];
  continueInterruptedTurn: AgentOperationsContextValue["continueInterruptedTurn"];
  cancelUsageLimitAutoResume: AgentOperationsContextValue["cancelUsageLimitAutoResume"];
  replyAgentApproval: AgentOperationsContextValue["replyAgentApproval"];
  answerAgentQuestion: AgentOperationsContextValue["answerAgentQuestion"];
  scheduleQueryUpdate: (updates: QueryUpdate) => void;
  selectAgentStudioSelection: SelectAgentStudioSelection;
};

export type UseAgentStudioSessionActionsResult = {
  isStarting: boolean;
  sessionStartModal: SessionStartModalModel | null;
  humanReviewFeedbackModal: HumanReviewFeedbackModalModel | null;
  startSessionRequest: (
    request: SessionStartLaunchRequest,
  ) => Promise<SessionStartWorkflowResult | undefined>;
  isSubmittingQuestionByRequestId: Record<string, boolean>;
  isSubmittingApprovalByRequestId: Record<string, boolean>;
  approvalReplyErrorByRequestId: Record<string, string>;
  isSessionWorking: boolean;
  isWaitingInput: boolean;
  messageDelivery: AgentChatSend;
  draftMcpOverrides: SessionMcpServerOverrides | undefined;
  onChangeDraftMcpOverrides: (overrides: SessionMcpServerOverrides | undefined) => void;
  /** The session mention scope that the composer and the send share. */
  sessionMentionScope: SessionMentionScope | null;
  canUseKickoffPrompt: boolean;
  kickoffLabel: string;
  canStopSession: boolean;
  canResumeSession: boolean;
  isResumingSession: boolean;
  resumeSessionError: string | null;
  persistentResumeError: string | null;
  onResumeSession: () => void;
  /** Cancels the planned auto-resume of a usage-limit stop of the selected session. */
  onCancelAutoResume: (stopId: string) => Promise<void>;
  startLaunchKickoff: () => Promise<void>;
  onSubmitQuestionAnswers: (requestId: string, answers: string[][]) => Promise<void>;
  onReplyApproval: (requestId: string, outcome: RuntimeApprovalReplyOutcome) => Promise<void>;
  handleWorkflowStepSelect: (role: AgentRole, sessionValue: string | null) => void;
  handleSessionSelectionChange: (nextValue: string) => void;
  handleCreateSession: (option: SessionCreateOption) => void;
  handlePrepareMessageFirstSession: (option: SessionCreateOption) => void;
  handleQuickAction: (option: AgentStudioSessionQuickActionOption) => void;
};

function useDraftSessionMcpOverrides(input: {
  activeWorkspaceId: string | null;
  taskId: string | null;
  role: AgentRole | null;
  selectedSessionIdentity: AgentStudioSelectedSessionState["identity"];
  runtimeKind: string | null;
}) {
  const resetKey = JSON.stringify([
    input.activeWorkspaceId,
    input.taskId,
    input.role,
    input.selectedSessionIdentity ? agentSessionIdentityKey(input.selectedSessionIdentity) : null,
    input.runtimeKind,
  ]);
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  const [draftMcpOverrides, setDraftMcpOverrides] = useState<SessionMcpServerOverrides | undefined>(
    undefined,
  );
  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey);
    setDraftMcpOverrides(undefined);
  }
  return { draftMcpOverrides, setDraftMcpOverrides };
}

function resolveSessionActionDerivedValues(input: {
  selectedTask: TaskCard | null;
  launchActionId: SessionLaunchActionId | null;
  selectedSessionIdentity: AgentStudioSelectedSessionState["identity"];
  loadedSession: AgentStudioSelectedSessionState["loadedSession"];
  activityState: AgentStudioSelectedSessionState["activityState"];
}) {
  const kickoffLabel =
    input.selectedTask && input.launchActionId
      ? input.selectedTask.taskWorkflow.launchDefinition(input.launchActionId).label
      : "Start session";
  const canStopSession =
    input.selectedSessionIdentity !== null &&
    isAgentSessionActivityWorking(
      input.loadedSession
        ? getAgentSessionActivityStateFromSession(input.loadedSession)
        : input.activityState,
    );
  const questionSessionScope =
    input.loadedSession?.sessionAssociation.kind === "unbound"
      ? undefined
      : input.loadedSession?.sessionAssociation;
  return { kickoffLabel, canStopSession, questionSessionScope };
}
/** The task context of the composer, with the active session ID once a session is selected. */
const currentTaskSession = (
  taskId: string | null | undefined,
  identity: { externalSessionId: string } | null,
) => {
  const trimmedTaskId = taskId?.trim();
  if (!trimmedTaskId) return null;
  return identity
    ? {
        kind: "task" as const,
        taskId: trimmedTaskId,
        externalSessionId: identity.externalSessionId,
      }
    : { kind: "task" as const, taskId: trimmedTaskId };
};

export function useAgentStudioSessionActions({
  activeWorkspaceId,
  branches = [],
  favoriteState,
  taskId,
  role,
  launchActionId,
  selectedSession,
  runtimeDefinitions,
  selectedModelDescriptor,
  isSelectionCatalogLoading,
  speedBlockedReason = null,
  supportsAttachments,
  sessionsForTask,
  selectedTask,
  assertCanPrepareSession,
  agentStudioReady,
  isActiveTaskReady,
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
}: UseAgentStudioSessionActionsArgs): UseAgentStudioSessionActionsResult {
  const sessionState = deriveAgentStudioSessionActionState({
    selectedSession,
    runtimeDefinitions,
  });
  const loadedSession = selectedSession.loadedSession;
  const selectedSessionIdentity = selectedSession.identity;
  const canStartRole = useCallback(
    (nextRole: AgentRole): boolean =>
      canStartAgentStudioSessionRole({
        taskId,
        role: nextRole,
        selectedTask,
        agentStudioReady,
        isActiveTaskReady,
      }),
    [agentStudioReady, isActiveTaskReady, selectedTask, taskId],
  );
  const sessionStartInput: Parameters<typeof useAgentStudioSessionStartFlow>[0] = {
    branches,
    favoriteState,
    taskId,
    role,
    launchActionId,
    selectedSessionIdentity,
    loadedSession,
    sessionsForTask,
    selectedTask,
    canStartRole,
    isSessionWorking: sessionState.isSessionWorking,
    selectionForNewSession,
    repoSettings,
    workspaceId: activeWorkspaceId,
    workspaceCheckout,
    runSessionStartWorkflow,
    scheduleQueryUpdate,
  };

  const {
    isStarting,
    sessionStartModal,
    humanReviewFeedbackModal,
    startSessionRequest,
    startPreparedSession,
    startLaunchKickoff,
    handleCreateSession,
    handleQuickAction,
  } = useAgentStudioSessionStartFlow(sessionStartInput);

  const stableSelectedSessionIdentity = useStableAgentSessionIdentity(selectedSessionIdentity);
  const { draftMcpOverrides, setDraftMcpOverrides } = useDraftSessionMcpOverrides({
    activeWorkspaceId,
    taskId,
    role,
    selectedSessionIdentity: stableSelectedSessionIdentity,
    runtimeKind: selectionForNewSession?.runtimeKind ?? null,
  });
  const handoff = useAgentStudioRuntimeHandoff(
    activeWorkspaceId ? { workspaceId: activeWorkspaceId, taskId, role } : null,
    stableSelectedSessionIdentity,
    selectedSession.handoffSource,
    selectAgentStudioSelection,
  );
  const sendTarget = useAgentStudioSendTarget({
    workspaceId: activeWorkspaceId,
    taskId,
    role,
    selectedSessionIdentity: stableSelectedSessionIdentity,
    isCatalogLoading: isSelectionCatalogLoading,
    speedBlockedReason,
    launchActionId,
    selectionForNewSession,
    draftMcpOverrides,
    selectedTask,
    startPreparedSession,
    scheduleQueryUpdate,
    canStartSession: role !== null && canStartRole(role),
    assertCanPrepareSession,
    agentStudioReady:
      agentStudioReady && (selectedSessionIdentity === null || selectedSession.preparation.ready),
    isStarting,
  });
  // The composer and the send use this one scope.
  const sessionMentionScope = useSessionMentionScope(
    activeWorkspaceId,
    currentTaskSession(taskId, stableSelectedSessionIdentity),
    stableSelectedSessionIdentity?.workingDirectory,
  );
  const messageDelivery = useAgentChatSend({
    identity: stableSelectedSessionIdentity,
    runtimeProfileId:
      loadedSession?.runtimeProfileId ?? selectedSession.selectedModel?.runtimeProfileId,
    workspaceId: activeWorkspaceId,
    runtimeDescriptor: sessionState.runtimeDescriptor,
    modelCatalog: selectedSession.runtimeData.modelCatalog,
    messages: loadedSession?.messages.items,
    runningTurnSelection: loadedSession?.runningTurnModel,
    isSessionWorking: sessionState.isSessionWorking,
    foregroundTurnActive: loadedSession?.foregroundTurnActive,
    isWaitingInput: sessionState.isWaitingInput,
    selectedModelDescriptor,
    draftRules: { reusablePrompts, supportsAttachments, sessionMentionScope },
    sendAgentMessage,
    target: sendTarget,
    handoff,
  });

  const isSessionWorking = sessionState.isSessionWorking;
  const canPrepareMessageFirstSession = useCallback(
    // A draft can choose another runtime before its first Send.
    (option: SessionCreateOption): boolean =>
      Boolean(taskId) && isActiveTaskReady && isRoleAvailableForTask(selectedTask, option.role),
    [isActiveTaskReady, selectedTask, taskId],
  );

  const { kickoffLabel, canStopSession, questionSessionScope } = resolveSessionActionDerivedValues({
    selectedTask,
    launchActionId,
    selectedSessionIdentity,
    loadedSession,
    activityState: selectedSession.activityState,
  });
  const { isSubmittingQuestionByRequestId, onSubmitQuestionAnswers } =
    useAgentSessionQuestionActions({
      sessionIdentity: selectedSessionIdentity,
      pendingQuestions: loadedSession?.pendingQuestions ?? EMPTY_PENDING_QUESTION_REQUESTS,
      canAnswerQuestions: agentStudioReady,
      answerAgentQuestion,
      sessionScope: questionSessionScope,
    });
  const { isSubmittingApprovalByRequestId, approvalReplyErrorByRequestId, onReplyApproval } =
    useAgentSessionApprovalActions({
      sessionIdentity: selectedSessionIdentity,
      pendingApprovals: loadedSession?.pendingApprovals ?? EMPTY_PENDING_APPROVAL_REQUESTS,
      canReplyToApprovals: agentStudioReady,
      replyAgentApproval,
    });

  const {
    handleWorkflowStepSelect,
    handleSessionSelectionChange,
    handlePrepareMessageFirstSession,
  } = useAgentStudioSelectionActions({
    taskId,
    sessionsForTask,
    canPrepareMessageFirstSession,
    selectAgentStudioSelection,
  });

  const canUseKickoffPrompt = canUseAgentStudioKickoffPrompt({
    selectedTask,
    canStartSession: role !== null && canStartRole(role),
    launchActionId,
  });
  const canResumeSession = sessionState.canResumeSession;

  const onCancelAutoResume = useCallback(
    (stopId: string): Promise<void> =>
      selectedSessionIdentity === null
        ? Promise.reject(new Error("Select the session, then cancel its auto-resume."))
        : cancelUsageLimitAutoResume(selectedSessionIdentity, stopId),
    [cancelUsageLimitAutoResume, selectedSessionIdentity],
  );
  const { isResumingSession, resumeSessionError, persistentResumeError, onResumeSession } =
    useAgentStudioInterruptedTurnResume(
      continueInterruptedTurn,
      selectedSessionIdentity,
      loadedSession,
    );

  return {
    isStarting,
    sessionStartModal,
    humanReviewFeedbackModal,
    startSessionRequest,
    isSubmittingQuestionByRequestId,
    isSubmittingApprovalByRequestId,
    approvalReplyErrorByRequestId,
    isSessionWorking,
    isWaitingInput: sessionState.isWaitingInput,
    messageDelivery,
    draftMcpOverrides,
    onChangeDraftMcpOverrides: setDraftMcpOverrides,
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
    handleCreateSession,
    handlePrepareMessageFirstSession,
    handleQuickAction,
  };
}

function useAgentStudioInterruptedTurnResume(
  continueInterruptedTurn: UseAgentStudioSessionActionsArgs["continueInterruptedTurn"],
  selectedSessionIdentity: AgentStudioSelectedSessionState["identity"],
  loadedSession: AgentStudioSelectedSessionState["loadedSession"],
) {
  const selectedSessionKey =
    selectedSessionIdentity === null ? null : agentSessionIdentityKey(selectedSessionIdentity);
  const { resume, isSessionResuming, resumeErrorForSession, persistentResumeErrorForSession } =
    useInterruptedTurnResume(continueInterruptedTurn, {
      sessionKey: selectedSessionKey,
      isLatestTurnSettled: hasSettledLatestTurn(loadedSession?.messages.items ?? []),
    });
  const isResumingSession = selectedSessionKey !== null && isSessionResuming(selectedSessionKey);
  const resumeSessionError =
    selectedSessionKey === null ? null : resumeErrorForSession(selectedSessionKey);
  const persistentResumeError =
    selectedSessionKey === null ? null : persistentResumeErrorForSession(selectedSessionKey);

  const onResumeSession = useCallback((): void => {
    if (selectedSessionIdentity === null) {
      return;
    }
    resume(selectedSessionIdentity);
  }, [resume, selectedSessionIdentity]);
  return { isResumingSession, resumeSessionError, persistentResumeError, onResumeSession };
}
