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
  type SessionMcpServerOverrides,
} from "@openducktor/contracts";
import type { AgentRole } from "@openducktor/core";
import { useMemo } from "react";
import { createScopedChatDraftPersistence } from "@openducktor/frontend-core/sessions/composer/scoped-chat-draft-persistence";
import { useIsStartedSession } from "@openducktor/frontend-core/sessions/startup/use-chat-start";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { AgentChatInterruptedTurnResumeModel } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import type {
  AgentChatSurfaceModel,
  ComposerModelControls,
} from "@/components/features/agents/agent-chat/agent-chat.types";
import type { AgentChatDraftScope } from "@openducktor/frontend-core/sessions/send/agent-chat-draft-scope";
import { useFailedTranscriptAction } from "@openducktor/frontend-core/sessions/transcript/use-failed-transcript-action";
import { deriveAgentChatReadiness } from "@openducktor/frontend-core/sessions/send/agent-chat-readiness";
import { resolveAgentChatRuntimePresentation } from "@openducktor/frontend-core/sessions/send/agent-chat-runtime-presentation";
import { resolveAgentChatTranscriptPresentation } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-presentation";
import { useTranscriptStateOnScreen } from "@openducktor/frontend-core/sessions/transcript/use-transcript-state-on-screen";
import { useAgentChatPresentation } from "@openducktor/frontend-core/sessions/transcript/use-agent-chat-presentation";
import { resolveAgentSessionAccentColor } from "@/components/features/agents/agent-accent-color";
import { useAgentChatSurfaceModel } from "@/components/features/agents/agent-chat/use-agent-chat-surface-model";
import { useWorktreeIssue } from "@openducktor/frontend-core/git/task/use-task-worktree-recovery";
import { useSessionComposerModel } from "@/components/features/agents/agent-chat/use-session-composer-model";
import type { SessionPromptInput } from "@openducktor/frontend-core/sessions/composer/prompt-input/use-session-prompt-input";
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
  newTaskChatKey,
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
  draftMcpOverrides?: SessionMcpServerOverrides | undefined;
  onChangeDraftMcpOverrides?: (overrides: SessionMcpServerOverrides | undefined) => void;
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

/** What the next message of the chat can use, from the runtime of the chat. */
export type AgentStudioChatComposerInput = {
  promptInput: SessionPromptInput;
  modelControls: ComposerModelControls;
  contextUsage: AgentStudioContextUsage;
};

export type AgentStudioChatComposerContext = {
  draftScope: AgentStudioChatDraftScope;
  workspaceId: string | null;
};

type UseAgentStudioChatModelArgs = {
  selectedSession: AgentStudioSelectedSessionContext;
  sessionActions: AgentStudioChatSessionActionsContext;
  composerInput: AgentStudioChatComposerInput;
  chatSettings: ChatSettings | null;
  runtimeDefinitions: RuntimeDescriptor[];
  composer: AgentStudioChatComposerContext;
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
  selectedSessionIdentity: AgentSessionIdentity | null;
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

/** What the selected session does now, and why its composer is read-only. */
function composerActivityOf({
  selectedSession: { selectedSession, pendingInput },
  sessionActions,
  historicalRuntimeReason,
  surfaceState,
}: {
  selectedSession: AgentStudioSelectedSessionContext;
  sessionActions: AgentStudioChatSessionActionsContext;
  historicalRuntimeReason: string | null;
  surfaceState: ReturnType<typeof deriveAgentStudioChatSurfaceState>;
}) {
  const { identity, loadedSession, preparation } = selectedSession;
  const { isStarting, messageDelivery } = sessionActions;
  const unavailableReason = loadedSession?.statusUnavailableReason;
  return {
    isReadOnly:
      historicalRuntimeReason !== null ||
      surfaceState.composerReadOnly ||
      preparation.error !== null ||
      Boolean(unavailableReason),
    readOnlyReason:
      unavailableReason ??
      historicalRuntimeReason ??
      surfaceState.composerReadOnlyReason ??
      preparation.error,
    isStarting,
    startsFirstMessage:
      messageDelivery.pendingFirstMessage !== null && (isStarting || identity === null),
    isSessionWorking: sessionActions.isSessionWorking,
    foregroundTurnActive: loadedSession?.foregroundTurnActive,
    isWaitingInput: sessionActions.isWaitingInput,
    waitingInputPlaceholder: pendingInput.waitingInputPlaceholder,
    isResumingSession: sessionActions.isResumingSession,
    canStopSession: sessionActions.canStopSession,
  };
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
  composerInput,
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
    skills: composerInput.promptInput.skills.skills,
    runtimeReadiness: selectedSessionState.runtimeReadiness,
  });
  const sessionAccentColor = resolveAgentSessionAccentColor({
    runtimeKind: selectedSessionIdentity?.runtimeKind ?? null,
  });
  const selectedSessionAuxiliaryError = selectedSessionState.sessionAuxiliaryError;
  const runtimeReadiness = selectedSessionState.runtimeReadiness;
  const pendingQuestions = selectedSession.pendingInput.pendingQuestions;
  const approvals = selectedSession.pendingInput.approvals;
  const selectedSessionKey = selectedSessionIdentity
    ? agentSessionIdentityKey(selectedSessionIdentity)
    : null;
  const selectedSessionTranscriptState = useTranscriptStateOnScreen(
    selectedSessionKey,
    selectedSessionState.transcriptState,
  );
  const stableSelectedSessionIdentity = useStableAgentSessionIdentity(selectedSessionIdentity);
  const transcriptTarget = useMemo(
    () =>
      toAgentStudioTranscriptTarget({
        identity: stableSelectedSessionIdentity,
        runtimeProfileId: selectedSessionState.loadedSession?.runtimeProfileId,
        workspaceId,
        taskId: selectedSession.taskId,
        role: selectedSession.role,
      }),
    [
      selectedSession.role,
      selectedSession.taskId,
      selectedSessionState.loadedSession?.runtimeProfileId,
      stableSelectedSessionIdentity,
      workspaceId,
    ],
  );
  const { drafts } = useClientConnection();
  const draftSession = useStableAgentSessionIdentity(draftIdentity);
  const newChatDraftKey = newTaskChatKey(
    composer.workspaceId,
    selectedSession.taskId,
    selectedSession.role,
  );
  const draftPersistence = useMemo(
    () =>
      draftSession && composer.workspaceId
        ? createAgentStudioChatDraftPersistence({
            drafts: drafts.chat,
            workspaceId: composer.workspaceId,
            taskId: selectedSession.taskId,
            session: draftSession,
          })
        : createScopedChatDraftPersistence(
            drafts.chat,
            drafts.chat.openMemoryDraft(composer.workspaceId ?? "", newChatDraftKey),
            selectedSession.taskId,
          ),
    [drafts, composer.workspaceId, selectedSession.taskId, draftSession, newChatDraftKey],
  );
  const showsStartedSession = useIsStartedSession(composer.workspaceId, draftSession);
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
  const { messageDelivery } = sessionActions;
  const { pendingFirstMessage } = messageDelivery;
  const startedFromKey = pendingFirstMessage && showsStartedSession ? newChatDraftKey : undefined;
  const composerDraftScope = useMemo<AgentChatDraftScope>(
    () => ({ key: draftStateKey, persistence: draftPersistence, startedFromKey }),
    [draftPersistence, draftStateKey, startedFromKey],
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
  const selectedTaskId = selectedSession.taskId;
  const owner = useRunnerSelection(activeWorkspace, selectedSession.selectedTask);
  const targetRunnerId = owner.ready || owner.isStarting ? owner.runnerId : null;
  const pullRequestSource = useMemo<PullRequestPickerSource | null>(
    () => resolvePullRequestSource(workspaceId, targetRunnerId, selectedTaskId),
    [selectedTaskId, workspaceId, targetRunnerId],
  );

  const taskClosed = selectedSession.selectedTask?.status === TASK_CLOSED_STATE;

  const composerPrediction = useSessionComposerPrediction(selectedSessionState.loadedSession);
  const worktreeIssue = useWorktreeIssue(
    workspaceId,
    selectedTaskId,
    selectedSessionState.worktreeUnavailable,
  );
  const composerModel = useSessionComposerModel({
    displayedSessionKey: selectedSessionKey,
    draftScope: composerDraftScope,
    identity: selectedSessionIdentity,
    stopSession: sessionActions.stopAgentSession,
    modelControls: composerInput.modelControls,
    promptInput: composerInput.promptInput,
    pullRequestSource,
    sessionMentionScope: sessionActions.sessionMentionScope,
    send: messageDelivery,
    hidesQueue: taskClosed || historicalRuntimeReason !== null,
    pendingSend: pendingSendContext,
    composerPrediction,
    activity: {
      ...composerActivityOf({
        selectedSession,
        sessionActions,
        historicalRuntimeReason,
        surfaceState,
      }),
      isInteractionEnabled: chatReadiness.interactionEnabled,
      goalRow,
      goalRowScope,
      backgroundTasks,
      contextUsage: composerInput.contextUsage,
    },
  });

  const forkScope = useMemo(
    () => resolveTaskSessionForkScope(workspaceId, selectedSession.taskId, selectedSession.role),
    [workspaceId, selectedSession.role, selectedSession.taskId],
  );
  const fork = useTaskSessionFork({
    runtimeProfileId: selectedSessionState.loadedSession?.runtimeProfileId,
    workspaceId,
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
  if (selectedSession.role) surfaceInput.composer = composerModel;
  const surfaceModel = useAgentChatSurfaceModel(surfaceInput);
  const forkThread = useMemo(
    () => ({
      ...surfaceModel.thread,
      worktreeIssue,
      pendingFirstMessage,
      forkActions: fork.actions,
      workflowTask: selectedSession.selectedTask,
    }),
    [
      surfaceModel.thread,
      fork.actions,
      pendingFirstMessage,
      selectedSession.selectedTask,
      worktreeIssue,
    ],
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
