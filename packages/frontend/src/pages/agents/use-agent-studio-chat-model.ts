import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import type { SessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import type { PullRequestPickerSource } from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import { useSessionBackgroundTasks } from "@openducktor/frontend-core/sessions/background-tasks/use-session-background-tasks";
import {
  useSessionGoalRow,
  useSessionGoalRowScope,
} from "@openducktor/frontend-core/sessions/goals/use-agent-session-goal-row";
import { findRuntimeDefinition } from "@openducktor/frontend-core/lib/agent-runtime";
import { toAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import { sessionForkDisabledReason } from "@openducktor/frontend-core/sessions/session-fork-availability";
import { useTaskSessionFork } from "./use-task-session-fork";
import { taskWaitsForMergePublication } from "@openducktor/workflows";
import type { AgentChatSend } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import {
  TASK_CLOSED_STATE,
  type ChatSettings,
  type RuntimeDescriptor,
} from "@openducktor/contracts";
import type { AgentModelSelection, AgentRole } from "@openducktor/core";
import { useMemo } from "react";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { AgentChatInterruptedTurnResumeModel } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import type {
  AgentChatSurfaceModel,
  AgentChatModel,
} from "@/components/features/agents/agent-chat/agent-chat.types";
import type { AgentChatDraftScope } from "@openducktor/frontend-core/sessions/send/agent-chat-draft-scope";
import { useFailedTranscriptAction } from "@openducktor/frontend-core/sessions/transcript/use-failed-transcript-action";
import { deriveAgentChatReadiness } from "@openducktor/frontend-core/sessions/send/agent-chat-readiness";
import { resolveAgentChatRuntimePresentation } from "@openducktor/frontend-core/sessions/send/agent-chat-runtime-presentation";
import { resolveAgentChatTranscriptPresentation } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-presentation";
import { useAgentChatPresentation } from "@openducktor/frontend-core/sessions/transcript/use-agent-chat-presentation";
import { resolveAgentSessionAccentColor } from "@/components/features/agents/agent-accent-color";
import { useAgentChatSurfaceModel } from "@/components/features/agents/agent-chat/use-agent-chat-surface-model";
import type { AgentChatComposerConfig } from "@/components/features/agents/agent-chat/use-agent-chat-composer-model";
import type { ComboboxOption } from "@/components/ui/combobox";
import type { AgentStudioContextUsage } from "@openducktor/frontend-core/sessions/composer/context-usage/context-usage-resolution";
import {
  agentSessionIdentityKey,
  matchesAgentSessionIdentity,
} from "@openducktor/frontend-core/lib/agent-session-identity";
import { latestTurnUsageLimit } from "@openducktor/frontend-core/lib/agent-session-interrupted-turn";
import { useStableAgentSessionIdentity } from "@openducktor/frontend-core/lib/use-stable-agent-session-identity";
import { useActiveWorkspace, useAgentSessionReadModelState } from "@/state/app-state-provider";
import type { AgentOperationsContextValue } from "@/types/state-slices";
import {
  type AgentStudioChatDraftScope,
  agentStudioChatDraftScopeKey,
  createAgentStudioChatDraftPersistence,
  taskDraftSession,
} from "@openducktor/frontend-core/sessions/composer/agent-studio-chat-draft";
import {
  deriveAgentStudioChatSurfaceState,
  resolveAgentStudioChatAuxiliaryError,
} from "./agent-studio-chat-surface-state";
import {
  toAgentStudioTranscriptSession,
  toAgentStudioTranscriptTarget,
} from "./agent-studio-transcript";
import type { AgentStudioSelectedSessionContext } from "./selected-session/selected-session-context";
import { usePendingSendContext } from "@/features/agent-chat-composer/use-pending-send-context";
import type { ChatCitationOwner } from "@openducktor/frontend-core/citations/chat-citation-storage";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import { documentVisibility } from "@/features/session-navigation/document-visibility";
import { useSessionComposerPrediction } from "@openducktor/frontend-core/sessions/composer/composer-prediction";

export type AgentStudioChatSessionActionsContext = {
  isStarting: boolean;
  isSessionWorking: boolean;
  isWaitingInput: boolean;
  messageDelivery: AgentChatSend;
  draftMcpOverrides?: import("@openducktor/contracts").SessionMcpServerOverrides | undefined;
  onChangeDraftMcpOverrides?: (
    overrides: import("@openducktor/contracts").SessionMcpServerOverrides | undefined,
  ) => void;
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
  onCancelAutoResume: (stopId: string) => Promise<void>;
  startLaunchKickoff: () => Promise<void>;
  sendAgentMessage: AgentOperationsContextValue["sendAgentMessage"];
  stopAgentSession: AgentOperationsContextValue["stopAgentSession"];
  loadAgentSessionHistory: AgentOperationsContextValue["loadAgentSessionHistory"];
};

export type AgentStudioChatModelSelectionContext = {
  selectedModelSelection: AgentModelSelection | null;
  speed: AgentChatModel["composer"]["speed"];
  selectedModelDescriptor?: AgentChatModel["composer"]["selectedModelDescriptor"];
  isSelectionCatalogLoading: boolean;
  supportsProfiles?: boolean;
  supportsAttachments: boolean;
  supportsSlashCommands: boolean;
  supportsFileSearch: boolean;
  supportsSkillReferences: boolean;
  supportsSubagentReferences: boolean;
  slashCommandCatalog: AgentChatModel["composer"]["slashCommandCatalog"];
  slashCommands: AgentChatModel["composer"]["slashCommands"];
  slashCommandsError: string | null;
  isSlashCommandsLoading: boolean;
  isMcpPromptsLoading: boolean;
  skillCatalog: AgentChatModel["composer"]["skillCatalog"];
  skills: AgentChatModel["composer"]["skills"];
  skillsError: string | null;
  isSkillsLoading: boolean;
  subagentCatalog: AgentChatModel["composer"]["subagentCatalog"];
  subagents: AgentChatModel["composer"]["subagents"];
  subagentsError: string | null;
  isSubagentsLoading: boolean;
  retrySlashCommands: AgentChatModel["composer"]["retrySlashCommands"];
  retrySkills: AgentChatModel["composer"]["retrySkills"];
  retrySubagents: AgentChatModel["composer"]["retrySubagents"];
  onCatalogMenuOpen: AgentChatModel["composer"]["onCatalogMenuOpen"];
  searchFiles: AgentChatModel["composer"]["searchFiles"];
  agentOptions: ComboboxOption[];
  modelPicker: AgentChatModel["composer"]["modelPicker"];
  variantOptions: ComboboxOption[];
  onSelectAgent: (agent: string) => void;
  onSelectVariant: (variant: string) => void;
  selectedSessionContextUsage: AgentStudioContextUsage;
};

export type AgentStudioChatComposerContext = {
  draftScope: AgentStudioChatDraftScope;
  workspaceId: string | null;
};

type UseAgentStudioChatModelArgs = {
  selectedSession: AgentStudioSelectedSessionContext;
  sessionActions: AgentStudioChatSessionActionsContext;
  modelSelection: AgentStudioChatModelSelectionContext;
  chatSettings: ChatSettings | null;
  runtimeDefinitions: RuntimeDescriptor[];
  composer: AgentStudioChatComposerContext;
};

const toChatContextUsage = (
  selectedSessionContextUsage: AgentStudioContextUsage,
): AgentChatModel["composer"]["contextUsage"] => {
  if (selectedSessionContextUsage === null) {
    return null;
  }

  const contextUsage: NonNullable<AgentChatModel["composer"]["contextUsage"]> = {
    totalTokens: selectedSessionContextUsage.totalTokens,
    contextWindow: selectedSessionContextUsage.contextWindow,
  };
  if (selectedSessionContextUsage.outputLimit !== undefined) {
    contextUsage.outputLimit = selectedSessionContextUsage.outputLimit;
  }
  return contextUsage;
};

function useAgentStudioHandoffTranscript({
  workspace,
  taskId,
  role,
  rawTranscriptSession,
  selectedSessionIdentity,
}: {
  workspace: ReturnType<typeof useActiveWorkspace>;
  taskId: string;
  role: string | null;
  rawTranscriptSession: ReturnType<typeof toAgentStudioTranscriptSession>;
  selectedSessionIdentity:
    | import("@openducktor/frontend-core/types/agent-orchestrator").AgentSessionIdentity
    | null;
}) {
  const handoff = useTaskRuntimeHandoff(
    workspace && taskId && role
      ? {
          workspaceId: workspace.workspaceId,
          taskId,
          role,
        }
      : null,
    selectedSessionIdentity,
  );
  const handoffScope = useMemo(
    () =>
      handoff
        ? {
            kind: "workflow" as const,
            workspaceId: handoff.chat.workspaceId,
            taskId: handoff.chat.taskId,
            role: handoff.chat.role,
          }
        : null,
    [handoff],
  );
  const handoffTranscript = useRuntimeHandoffTranscript({
    session: rawTranscriptSession,
    chat: handoff?.chat,
    workspaceId: workspace?.workspaceId ?? null,
    scope: handoffScope,
    links: handoff?.links,
  });
  const historicalRuntimeReason =
    handoff &&
    selectedSessionIdentity &&
    !matchesAgentSessionIdentity(selectedSessionIdentity, handoff.active)
      ? "Reopen the chat to continue with its active runtime."
      : null;
  return {
    handoffTranscript,
    historicalRuntimeReason,
    draftIdentity:
      selectedSessionIdentity && taskDraftSession(selectedSessionIdentity, handoff?.chat.first),
  };
}

/** The citations belong to the chat of the draft, which a runtime handoff keeps. */
const toCitationOwner = (
  workspaceId: string | null,
  session: AgentSessionIdentity | null,
): ChatCitationOwner | null =>
  workspaceId && session ? { workspaceId, ...toAgentSessionIdentity(session) } : null;

function resolveComposerReadOnlyState(input: {
  historicalRuntimeReason: string | null;
  composerReadOnly: boolean;
  composerReadOnlyReason: string | null;
  preparationError: string | null;
  statusUnavailableReason: string | null | undefined;
}) {
  const isReadOnly =
    input.historicalRuntimeReason !== null ||
    input.composerReadOnly ||
    input.preparationError !== null ||
    Boolean(input.statusUnavailableReason);
  const readOnlyReason =
    input.statusUnavailableReason ??
    input.historicalRuntimeReason ??
    input.composerReadOnlyReason ??
    input.preparationError;
  return { isReadOnly, readOnlyReason };
}

function resolveTaskSessionForkScope(
  workspaceId: string | null,
  taskId: string,
  role: AgentRole | null,
): { kind: "workflow"; workspaceId: string; taskId: string; role: AgentRole } | null {
  if (!workspaceId || !role) return null;
  return { kind: "workflow", workspaceId, taskId, role };
}

function resolveInterruptedTurnResume(input: {
  canResumeSession: boolean;
  isResumingSession: boolean;
  resumeSessionError: string | null;
  onResumeSession: () => void;
  messages: Parameters<typeof latestTurnUsageLimit>[0] | undefined;
  autoResume: AgentChatInterruptedTurnResumeModel["autoResume"];
  onCancelAutoResume: (stopId: string) => Promise<void>;
}): AgentChatInterruptedTurnResumeModel | undefined {
  if (!input.canResumeSession) return undefined;
  return {
    isPending: input.isResumingSession,
    error: input.resumeSessionError,
    onResume: input.onResumeSession,
    usageLimit: latestTurnUsageLimit(input.messages ?? []),
    autoResume: input.autoResume,
    onCancelAutoResume: input.onCancelAutoResume,
  };
}

function resolvePendingSendOwner(
  workspaceId: string | null,
  taskId: string,
): { kind: "task"; workspaceId: string; taskId: string } | null {
  if (!workspaceId) return null;
  return { kind: "task", workspaceId, taskId };
}

function resolvePullRequestSource(
  workspaceId: string | null,
  targetRunnerId: string | null,
  taskId: string,
): PullRequestPickerSource | null {
  if (!workspaceId || !targetRunnerId) return null;
  return { workspace: { workspaceId, targetRunnerId }, taskId: taskId || undefined };
}

export function useAgentStudioChatModel({
  selectedSession,
  sessionActions,
  modelSelection,
  chatSettings,
  runtimeDefinitions,
  composer,
}: UseAgentStudioChatModelArgs): AgentChatSurfaceModel {
  const activeWorkspace = useActiveWorkspace();
  const workspaceId = activeWorkspace?.workspaceId ?? null;
  const { loadAgentSessionHistory } = sessionActions;
  const selectedSessionState = selectedSession.selectedSession;
  const selectedSessionIdentity = selectedSessionState.identity;
  const { sessionReadModelLoadState, reloadSessionReadModel } = useAgentSessionReadModelState(
    selectedSessionIdentity?.runnerId,
  );
  const goalRow = useSessionGoalRow({
    workspaceId,
    identity: selectedSessionIdentity,
    runtimeDescriptor: selectedSessionIdentity
      ? findRuntimeDefinition(runtimeDefinitions, selectedSessionIdentity.runtimeKind)
      : null,
  });
  const goalRowScope = useSessionGoalRowScope(selectedSessionIdentity);
  const backgroundTasks = useSessionBackgroundTasks({
    workspaceId,
    identity: selectedSessionIdentity,
  });
  const selectedSessionRuntimeData = selectedSessionState.runtimeData;
  const rawTranscriptSession = useMemo(
    () =>
      toAgentStudioTranscriptSession({
        identity: selectedSessionIdentity,
        activityState: selectedSessionState.activityState,
        loadedSession: selectedSessionState.loadedSession,
      }),
    [
      selectedSessionIdentity,
      selectedSessionState.activityState,
      selectedSessionState.loadedSession,
    ],
  );
  const pendingApprovalRequests = selectedSession.pendingInput.pendingApprovalRequests;
  const pendingQuestionRequests = selectedSession.pendingInput.pendingQuestionRequests;
  const { handoffTranscript, historicalRuntimeReason, draftIdentity } =
    useAgentStudioHandoffTranscript({
      workspace: activeWorkspace,
      taskId: selectedSession.taskId,
      role: selectedSession.role,
      rawTranscriptSession,
      selectedSessionIdentity,
    });
  const {
    transcriptSession,
    runtimeBlockedAction,
    subagentPendingApprovalCountBySessionKey,
    subagentPendingQuestionCountBySessionKey,
  } = useAgentChatPresentation({
    session: handoffTranscript,
    sessionIdentity: selectedSessionIdentity,
    pendingApprovals: pendingApprovalRequests,
    pendingQuestions: pendingQuestionRequests,
    skills: modelSelection.skills,
    runtimeReadiness: selectedSessionState.runtimeReadiness,
  });
  const sessionAccentColor = resolveAgentSessionAccentColor({
    runtimeKind: selectedSessionIdentity?.runtimeKind ?? null,
  });
  const chatContextUsage = useMemo(
    () => toChatContextUsage(modelSelection.selectedSessionContextUsage),
    [modelSelection.selectedSessionContextUsage],
  );
  const selectedSessionTranscriptState = selectedSessionState.transcriptState;
  const selectedSessionAuxiliaryError = selectedSessionState.sessionAuxiliaryError;
  const runtimeReadiness = selectedSessionState.runtimeReadiness;
  const pendingQuestions = selectedSession.pendingInput.pendingQuestions;
  const approvals = selectedSession.pendingInput.approvals;
  const selectedSessionKey = selectedSessionIdentity
    ? agentSessionIdentityKey(selectedSessionIdentity)
    : null;
  const stableSelectedSessionIdentity = useStableAgentSessionIdentity(selectedSessionIdentity);
  const transcriptTarget = useMemo(
    () =>
      toAgentStudioTranscriptTarget({
        identity: stableSelectedSessionIdentity,
        runtimeProfileId: selectedSessionState.loadedSession?.runtimeProfileId,
        workspaceId: activeWorkspace?.workspaceId ?? null,
        taskId: selectedSession.taskId,
        role: selectedSession.role,
      }),
    [
      activeWorkspace?.workspaceId,
      selectedSession.role,
      selectedSession.taskId,
      selectedSessionState.loadedSession?.runtimeProfileId,
      stableSelectedSessionIdentity,
    ],
  );
  const chatDrafts = useClientConnection().drafts.chat;
  const draftSession = useStableAgentSessionIdentity(draftIdentity);
  const draftPersistence = useMemo(
    () =>
      createAgentStudioChatDraftPersistence({
        drafts: chatDrafts,
        workspaceId: composer.workspaceId,
        taskId: selectedSession.taskId,
        session: draftSession,
      }),
    [chatDrafts, composer.workspaceId, selectedSession.taskId, draftSession],
  );
  const surfaceState = useMemo(
    () =>
      deriveAgentStudioChatSurfaceState({
        taskId: selectedSession.taskId,
        selectedSessionKey,
        transcriptState: selectedSessionTranscriptState,
        workflow: {
          selectedRoleAvailable: selectedSession.workflow.selectedRoleAvailable,
          selectedRoleReadOnlyReason: selectedSession.workflow.selectedRoleReadOnlyReason,
        },
        isStarting: sessionActions.isStarting,
        canUseKickoffPrompt: sessionActions.canUseKickoffPrompt,
        kickoffLabel: sessionActions.kickoffLabel,
        startLaunchKickoff: sessionActions.startLaunchKickoff,
      }),
    [
      selectedSessionKey,
      selectedSession.taskId,
      selectedSession.workflow.selectedRoleAvailable,
      selectedSession.workflow.selectedRoleReadOnlyReason,
      selectedSessionTranscriptState,
      sessionActions.canUseKickoffPrompt,
      sessionActions.isStarting,
      sessionActions.kickoffLabel,
      sessionActions.startLaunchKickoff,
    ],
  );
  const transcriptRecovery = useFailedTranscriptAction({
    scopeKey: `${workspaceId}:${selectedSession.taskId}`,
    transcriptState: selectedSessionTranscriptState,
    identity: selectedSessionIdentity,
    hasLoadedSession: selectedSessionState.loadedSession !== null,
    observationFailed:
      sessionReadModelLoadState.kind === "failed" || selectedSessionAuxiliaryError !== null,
    observationPending: sessionReadModelLoadState.kind === "loading",
    loadHistory: loadAgentSessionHistory,
    reloadReadModel: reloadSessionReadModel,
  });
  const failedTranscriptAction = transcriptRecovery.action;
  const chatReadiness = useMemo(
    () =>
      deriveAgentChatReadiness({
        transcriptState: selectedSessionTranscriptState,
        runtimeReadiness: {
          state: runtimeReadiness.state,
          message: runtimeReadiness.message,
        },
        runtimeBlockedAction,
        failedTranscriptAction,
      }),
    [
      failedTranscriptAction,
      runtimeBlockedAction,
      runtimeReadiness.message,
      runtimeReadiness.state,
      selectedSessionTranscriptState,
    ],
  );
  const runtimePresentation = useMemo(
    () =>
      resolveAgentChatRuntimePresentation({
        runtimeDefinitions,
        runtimeKind: selectedSessionIdentity?.runtimeKind ?? null,
      }),
    [runtimeDefinitions, selectedSessionIdentity?.runtimeKind],
  );
  const transcript = useMemo(
    () =>
      resolveAgentChatTranscriptPresentation({
        workspaceId,
        sessionKey: selectedSessionKey,
        session: transcriptSession,
        target: transcriptTarget,
        state: selectedSessionTranscriptState,
        notice: chatReadiness.transcriptNotice,
      }),
    [
      workspaceId,
      chatReadiness.transcriptNotice,
      selectedSessionKey,
      selectedSessionTranscriptState,
      transcriptSession,
      transcriptTarget,
    ],
  );
  const draftStateKey = agentStudioChatDraftScopeKey(composer.workspaceId, composer.draftScope);
  const composerDraftScope = useMemo<AgentChatDraftScope>(
    () => ({
      key: draftStateKey,
      persistence: draftPersistence,
    }),
    [draftPersistence, draftStateKey],
  );
  const onResumeSession = sessionActions.onResumeSession;
  const pendingSendOwner = useMemo(
    () => resolvePendingSendOwner(composer.workspaceId, selectedSession.taskId),
    [composer.workspaceId, selectedSession.taskId],
  );
  const citationOwner = useMemo(
    () => toCitationOwner(composer.workspaceId, draftSession),
    [composer.workspaceId, draftSession],
  );
  const pendingSendContext = usePendingSendContext({
    owner: pendingSendOwner,
    citationOwner,
    workingDirectory: selectedSessionIdentity?.workingDirectory ?? null,
    onSend: sessionActions.messageDelivery.onSend,
    visibility: documentVisibility,
  });
  const { messageDelivery } = sessionActions;
  const { onCancelAutoResume } = sessionActions;
  const autoResume = selectedSessionState.loadedSession?.usageLimitAutoResume;
  const interruptedTurnResume = useMemo<AgentChatInterruptedTurnResumeModel | undefined>(
    () =>
      resolveInterruptedTurnResume({
        canResumeSession: sessionActions.canResumeSession,
        isResumingSession: sessionActions.isResumingSession,
        resumeSessionError: sessionActions.resumeSessionError,
        onResumeSession,
        messages: transcriptSession?.messages.items,
        autoResume,
        onCancelAutoResume,
      }),
    [
      autoResume,
      onCancelAutoResume,
      onResumeSession,
      sessionActions.canResumeSession,
      sessionActions.isResumingSession,
      sessionActions.resumeSessionError,
      transcriptSession?.messages,
    ],
  );
  const pendingSendItems = pendingSendContext.pendingSendItems;
  const selectedTaskId = selectedSession.taskId;
  const owner = useRunnerSelection(activeWorkspace, selectedSession.selectedTask);
  const targetRunnerId = owner.ready ? owner.runnerId : null;
  const pullRequestSource = useMemo<PullRequestPickerSource | null>(
    () => resolvePullRequestSource(workspaceId, targetRunnerId, selectedTaskId),
    [selectedTaskId, workspaceId, targetRunnerId],
  );

  const taskClosed = selectedSession.selectedTask?.status === TASK_CLOSED_STATE;
  const { sessionMentionScope } = sessionActions;

  const composerPrediction = useSessionComposerPrediction(selectedSessionState.loadedSession);
  const composerConfig = useMemo<AgentChatComposerConfig>(() => {
    const readOnlyState = resolveComposerReadOnlyState({
      historicalRuntimeReason,
      composerReadOnly: surfaceState.composerReadOnly,
      composerReadOnlyReason: surfaceState.composerReadOnlyReason,
      preparationError: selectedSessionState.preparation.error,
      statusUnavailableReason: selectedSessionState.loadedSession?.statusUnavailableReason,
    });
    const config: AgentChatComposerConfig = {
      ...messageDelivery,
      messageQueue:
        taskClosed || historicalRuntimeReason !== null ? null : messageDelivery.messageQueue,
      goalRow,
      goalRowScope,
      backgroundTasks,
      displayedSessionKey: selectedSessionKey,
      selectedSession: selectedSessionIdentity,
      isSessionWorking: sessionActions.isSessionWorking,
      foregroundTurnActive: selectedSessionState.loadedSession?.foregroundTurnActive,
      isWaitingInput: sessionActions.isWaitingInput,
      waitingInputPlaceholder: selectedSession.pendingInput.waitingInputPlaceholder,
      canStopSession: sessionActions.canStopSession,
      stopAgentSession: sessionActions.stopAgentSession,
      isResumingSession: sessionActions.isResumingSession,
      isReadOnly: readOnlyState.isReadOnly,
      readOnlyReason: readOnlyState.readOnlyReason,
      draftScope: composerDraftScope,
      pendingSendItems,
      citationOwnerKey: pendingSendContext.citationOwnerKey,
      commentOwnerKey: pendingSendContext.commentOwnerKey,
      onSend: pendingSendContext.onSend,
      isStarting: sessionActions.isStarting,
      contextUsage: chatContextUsage,
      selectedModelSelection: modelSelection.selectedModelSelection,
      speed: modelSelection.speed,
      selectedModelDescriptor: modelSelection.selectedModelDescriptor,
      isSelectionCatalogLoading: modelSelection.isSelectionCatalogLoading,
      supportsProfiles: modelSelection.supportsProfiles ?? true,
      supportsAttachments: modelSelection.supportsAttachments,
      supportsSlashCommands: modelSelection.supportsSlashCommands,
      supportsFileSearch: modelSelection.supportsFileSearch,
      supportsSkillReferences: modelSelection.supportsSkillReferences,
      supportsSubagentReferences: modelSelection.supportsSubagentReferences,
      slashCommandCatalog: modelSelection.slashCommandCatalog,
      slashCommands: modelSelection.slashCommands,
      slashCommandsError: modelSelection.slashCommandsError,
      isSlashCommandsLoading: modelSelection.isSlashCommandsLoading,
      isMcpPromptsLoading: modelSelection.isMcpPromptsLoading,
      skillCatalog: modelSelection.skillCatalog,
      skills: modelSelection.skills,
      skillsError: modelSelection.skillsError,
      isSkillsLoading: modelSelection.isSkillsLoading,
      subagentCatalog: modelSelection.subagentCatalog,
      subagents: modelSelection.subagents,
      subagentsError: modelSelection.subagentsError,
      isSubagentsLoading: modelSelection.isSubagentsLoading,
      retrySlashCommands: modelSelection.retrySlashCommands,
      retrySkills: modelSelection.retrySkills,
      retrySubagents: modelSelection.retrySubagents,
      onCatalogMenuOpen: modelSelection.onCatalogMenuOpen,
      searchFiles: modelSelection.searchFiles,
      pullRequestSource,
      sessionMentionScope,
      agentOptions: modelSelection.agentOptions,
      modelPicker: modelSelection.modelPicker,
      variantOptions: modelSelection.variantOptions,
      onSelectAgent: modelSelection.onSelectAgent,
      onSelectVariant: modelSelection.onSelectVariant,
      composerPrediction,
    };
    return config;
  }, [
    composerPrediction,
    chatContextUsage,
    composerDraftScope,
    historicalRuntimeReason,
    taskClosed,
    selectedSessionState.preparation.error,
    selectedSessionState.loadedSession?.foregroundTurnActive,
    selectedSessionState.loadedSession?.statusUnavailableReason,
    modelSelection.agentOptions,
    modelSelection.isSelectionCatalogLoading,
    modelSelection.isSlashCommandsLoading,
    modelSelection.isMcpPromptsLoading,
    modelSelection.isSkillsLoading,
    modelSelection.isSubagentsLoading,
    modelSelection.modelPicker,
    modelSelection.onCatalogMenuOpen,
    modelSelection.onSelectAgent,
    modelSelection.onSelectVariant,
    modelSelection.retrySkills,
    modelSelection.retrySlashCommands,
    modelSelection.retrySubagents,
    modelSelection.searchFiles,
    pullRequestSource,
    sessionMentionScope,
    modelSelection.selectedModelDescriptor,
    modelSelection.selectedModelSelection,
    modelSelection.speed,
    modelSelection.slashCommandCatalog,
    modelSelection.slashCommands,
    modelSelection.slashCommandsError,
    modelSelection.skillCatalog,
    modelSelection.skills,
    modelSelection.skillsError,
    modelSelection.subagentCatalog,
    modelSelection.subagents,
    modelSelection.subagentsError,
    modelSelection.supportsFileSearch,
    modelSelection.supportsAttachments,
    modelSelection.supportsProfiles,
    modelSelection.supportsSkillReferences,
    modelSelection.supportsSlashCommands,
    modelSelection.supportsSubagentReferences,
    modelSelection.variantOptions,
    pendingSendContext.onSend,
    pendingSendContext.citationOwnerKey,
    pendingSendContext.commentOwnerKey,
    messageDelivery,
    pendingSendItems,
    selectedSession.pendingInput.waitingInputPlaceholder,
    selectedSessionIdentity,
    selectedSessionKey,
    surfaceState.composerReadOnly,
    surfaceState.composerReadOnlyReason,
    sessionActions.canStopSession,
    goalRow,
    goalRowScope,
    backgroundTasks,
    sessionActions.isResumingSession,
    sessionActions.isSessionWorking,
    sessionActions.isStarting,
    sessionActions.isWaitingInput,
    sessionActions.stopAgentSession,
  ]);

  const forkScope = useMemo(
    () =>
      resolveTaskSessionForkScope(
        activeWorkspace?.workspaceId ?? null,
        selectedSession.taskId,
        selectedSession.role,
      ),
    [activeWorkspace?.workspaceId, selectedSession.role, selectedSession.taskId],
  );
  const fork = useTaskSessionFork({
    runtimeProfileId: selectedSessionState.loadedSession?.runtimeProfileId,
    workspaceId: activeWorkspace?.workspaceId ?? null,
    identity: selectedSessionIdentity,
    scope: forkScope,
    disabledReason: sessionForkDisabledReason({
      runtimeReadiness,
      interactionEnabled: chatReadiness.interactionEnabled,
      readOnly: surfaceState.composerReadOnly,
      readOnlyReason: surfaceState.composerReadOnlyReason,
      error: selectedSessionState.preparation.error,
      waitsForMergePublication:
        selectedSession.selectedTask !== null &&
        taskWaitsForMergePublication(selectedSession.selectedTask),
    }),
  });

  const surfaceInput: Parameters<typeof useAgentChatSurfaceModel>[0] = {
    modelCatalog: selectedSessionRuntimeData.modelCatalog,
    transcript,
    chatSettings,
    sessionAuxiliaryError: resolveAgentStudioChatAuxiliaryError({
      forkError: fork.error,
      transcriptRecoveryError: transcriptRecovery.error,
      session: selectedSessionState,
      canResumeSession: sessionActions.canResumeSession,
      persistentResumeError: sessionActions.persistentResumeError,
    }),
    interactionEnabled: chatReadiness.interactionEnabled,
    runtimePresentation,
    emptyState: selectedSession.role
      ? surfaceState.emptyState
      : { title: "This step needs a person. Use the task actions above." },
    pendingApprovalRequests,
    pendingQuestionRequests,
    todos: selectedSessionRuntimeData.todos,
    sessionAccentColor,
    pendingQuestions,
    approvals,
    interruptedTurnResume,
    subagentPendingApprovalCountBySessionKey,
    subagentPendingQuestionCountBySessionKey,
  };
  if (selectedSession.role) surfaceInput.composer = composerConfig;
  const surfaceModel = useAgentChatSurfaceModel(surfaceInput);
  const forkThread = useMemo(
    () => ({
      ...surfaceModel.thread,
      forkActions: fork.actions,
      workflowTask: selectedSession.selectedTask,
    }),
    [surfaceModel.thread, fork.actions, selectedSession.selectedTask],
  );

  return useMemo(
    () =>
      ({
        ...surfaceModel,
        thread: forkThread,
      }) satisfies AgentChatSurfaceModel,
    [surfaceModel, forkThread],
  );
}
import { useRuntimeHandoffTranscript } from "@openducktor/frontend-core/sessions/transcript/use-runtime-handoff-transcript";
import { useTaskRuntimeHandoff } from "@openducktor/frontend-core/sessions/send/use-task-runtime-handoff";
