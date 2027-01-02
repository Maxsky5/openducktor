import { isAgentSessionTranscriptLoading } from "@openducktor/frontend-core/sessions/agent-orchestrator/transcript/session-transcript-state";
import { useSessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { useSessionBackgroundTasks } from "@openducktor/frontend-core/sessions/background-tasks/use-session-background-tasks";
import {
  useSessionGoalRow,
  useSessionGoalRowScope,
} from "@openducktor/frontend-core/sessions/goals/use-agent-session-goal-row";
import { sessionForkDisabledReason } from "@openducktor/frontend-core/sessions/session-fork-availability";
import { useWorkspaceSessionFork } from "./use-workspace-session-fork";
import {
  useWorkspaceSessionComposer,
  useWorkspaceSessionChatDelivery,
} from "./workspace-session-chat-composer";
import { buildWorkspaceInterruptedTurnResume } from "./workspace-session-interrupted-turn";
import {
  canInteractWithWorkspaceSession,
  canResumeWorkspaceSession,
  projectWorkspaceSessionChatState,
} from "@openducktor/frontend-core/workspace-sessions/chat/workspace-session-chat-state";
import { useSessionPromptInput } from "@openducktor/frontend-core/sessions/composer/prompt-input/use-session-prompt-input";
import {
  type ChatSettings,
  type ReusablePrompt,
  type WorkspaceSession,
  workspaceSessionReadDirectory,
} from "@openducktor/contracts";
import type { AgentUserMessagePart } from "@openducktor/core";
import { type ReactElement, useMemo, useRef } from "react";
import { useStartedSessionNextModel } from "@openducktor/frontend-core/sessions/startup/use-chat-start";
import { useContinuedDraftComposer } from "@/features/session-startup/composer-dock-glide";
import { InlineStartup } from "@/features/session-startup/inline-session-startup";
import type { AgentChatComposerHandle } from "@/components/features/agents/agent-chat/agent-chat-composer";
import { AgentChatSurface } from "@/components/features/agents/agent-chat/agent-chat";
import { resolveAgentChatRuntimePresentation } from "@openducktor/frontend-core/sessions/send/agent-chat-runtime-presentation";
import { useAgentChatSurfaceModel } from "@/components/features/agents/agent-chat/use-agent-chat-surface-model";
import { resolveAgentSessionAccentColor } from "@/components/features/agents/agent-accent-color";
import { useAgentSessionApprovalActions } from "@openducktor/frontend-core/sessions/pending-input/use-agent-session-approval-actions";
import { useAgentSessionQuestionActions } from "@openducktor/frontend-core/sessions/pending-input/use-agent-session-question-actions";
import { useSelectedSessionContextUsage } from "@openducktor/frontend-core/sessions/composer/context-usage/use-selected-session-context-usage";
import { isAgentSessionBlockedOnInput } from "@openducktor/frontend-core/lib/agent-session-waiting-input";
import { runtimeReadinessTargetForRuntime } from "@openducktor/frontend-core/lib/runtime-readiness";
import { useRuntimeReadiness } from "@openducktor/frontend-core/lib/use-runtime-readiness";
import { isAwaitingReportedTurn } from "@openducktor/frontend-core/lib/agent-session-interrupted-turn";
import { useStableAgentSessionIdentity } from "@openducktor/frontend-core/lib/use-stable-agent-session-identity";
import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useAgentOperations, useAgentSessionReadModelState } from "@/state/app-state-provider";
import { useAgentSession } from "@openducktor/frontend-core/sessions/session-store-hooks";
import { useSessionComposerPrediction } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import { useSelectedSessionContextLoad } from "@openducktor/frontend-core/sessions/agent-orchestrator/history/use-selected-session-context-load";
import { useSelectedSessionHistoryLoad } from "@openducktor/frontend-core/sessions/agent-orchestrator/history/use-selected-session-history-load";
import { useSessionRuntimeData } from "@openducktor/frontend-core/sessions/agent-orchestrator/hooks/use-session-runtime-data";
import { workspaceSessionIdentity } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { useWorkspaceSessionChatDraftPersistence } from "@openducktor/frontend-core/sessions/composer/workspace-session-chat-draft";
import type { ActiveWorkspace } from "@/types/state-slices";
import { useWorkspaceAccess } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import { readableCheckout } from "@openducktor/frontend-core/workspaces/workspace-runner";
import {
  useWorkspaceConflictChatActions,
  type WorkspaceConflictChatActions,
} from "./use-workspace-conflict-chat-actions";
import { useWorkspaceSessionChatActions } from "./use-workspace-session-chat-actions";
import { useWorkspaceSessionTranscript } from "./use-workspace-session-transcript";
import { blockedSpeedReason } from "@openducktor/frontend-core/sessions/model-selection/model-picker-presentation";
import { useWorkspaceSessionModelPicker } from "./use-workspace-session-model-picker";
import { useWorkspaceSessionModelTarget } from "./use-workspace-session-model-target";
import {
  projectAcceptedWorkspaceChat,
  useRuntimeHandoff,
} from "@openducktor/frontend-core/sessions/send/runtime-handoff";
import { useToolCompletionRefresh } from "@/features/agent-studio-build-tools/use-tool-completion-refresh";
import { LocalImageReadsEnabledContext } from "@/state/queries/local-images";

type WorkspaceSessionChatProps = {
  isActive: boolean;
  workspace: ActiveWorkspace;
  record: WorkspaceSession;
  chatSettings: ChatSettings | null;
  reusablePrompts: ReusablePrompt[];
  onToolRefresh: () => void;
  isMounted: () => boolean;
  onActionsReady?:
    | ((ownerKey: string, actions: WorkspaceConflictChatActions | null) => void)
    | undefined;
  /** Changes the parts of each message that the user sends or edits, before the send. */
  decorateOutgoingParts?: ((parts: AgentUserMessagePart[]) => AgentUserMessagePart[]) | undefined;
};

function useWorkspaceChatHandoff(workspace: ActiveWorkspace, savedRecord: WorkspaceSession) {
  const savedIdentity = useStableAgentSessionIdentity(workspaceSessionIdentity(savedRecord));
  const archived = savedRecord.archivedAt !== null;
  const chat = useMemo(
    () =>
      archived
        ? null
        : {
            kind: "workspace_session" as const,
            workspaceId: workspace.workspaceId,
            sessionId: savedRecord.id,
          },
    [archived, workspace.workspaceId, savedRecord.id],
  );
  const handoff = useRuntimeHandoff(chat, savedIdentity, savedRecord.runtimeProfileId);
  const { acceptedLink, acceptedModel } = handoff;
  const record = useMemo(
    () => projectAcceptedWorkspaceChat(savedRecord, acceptedLink, acceptedModel),
    [savedRecord, acceptedLink, acceptedModel],
  );
  return { record, handoff };
}

const firstError = (errors: readonly (string | null | undefined)[]): string | null =>
  errors.find((error) => error != null) ?? null;

function useWorkspaceChatReadiness(record: WorkspaceSession) {
  const readModel = useAgentSessionReadModelState(record.runnerId);
  const runtimeReadiness = useRuntimeReadiness({
    runnerId: record.runnerId,
    hasWorkspace: true,
    runtimeTarget: runtimeReadinessTargetForRuntime(record.runtimeKind, record.runtimeProfileId),
  });
  const canPrepare =
    runtimeReadiness.state === "ready" && readModel.sessionReadModelLoadState.kind === "ready";
  return { readModel, runtimeReadiness, canPrepare };
}

function useWorkspaceSessionChatSurface({
  isActive,
  workspace,
  record: savedRecord,
  chatSettings,
  reusablePrompts,
  onToolRefresh,
  isMounted,
  onActionsReady,
  decorateOutgoingParts,
}: WorkspaceSessionChatProps) {
  const { record, handoff } = useWorkspaceChatHandoff(workspace, savedRecord);
  const access = useWorkspaceAccess(workspace, record.runnerId);
  const checkout = readableCheckout(access);
  const pullRequestSource = useMemo(
    () =>
      checkout && {
        workspace: { workspaceId: workspace.workspaceId, targetRunnerId: checkout.runnerId },
      },
    [workspace.workspaceId, checkout],
  );
  const identity = useStableAgentSessionIdentity(workspaceSessionIdentity(record));
  const session = useAgentSession(identity);
  const composerPrediction = useSessionComposerPrediction(identity);
  const activeSession = isActive ? session : null;
  useToolCompletionRefresh(activeSession, onToolRefresh);
  const sessionMentionScope = useSessionMentionScope(
    workspace.workspaceId,
    {
      kind: "workspace",
      workspaceSessionId: record.id,
    },
    record.executionTarget.workingDirectory,
    record.runnerId,
  );
  const draftPersistence = useWorkspaceSessionChatDraftPersistence(
    workspace.workspaceId,
    record.id,
    record.runnerId,
  );
  const operations = useAgentOperations();
  const runtime = useRuntimeAvailabilityContext(record.runnerId);
  const { readModel, runtimeReadiness, canPrepare } = useWorkspaceChatReadiness(record);
  const actions = useWorkspaceSessionChatActions(
    workspace,
    record,
    isMounted,
    canPrepare,
    isActive,
  );
  const { isStarting, awaitsReopen, isStartupPending, pendingFirstMessage } = actions;
  const recordsError = readModel.workspaceSessionRecordsError;
  const fault = readModel.getSessionFault(identity);
  const chatState = useMemo(
    () =>
      projectWorkspaceSessionChatState({
        workspaceId: workspace.workspaceId,
        record,
        identity,
        session,
        readModelLoadState: readModel.sessionReadModelLoadState,
        runtimeReadinessState: runtimeReadiness.state,
        fault,
      }),
    [
      record,
      identity,
      session,
      readModel.sessionReadModelLoadState,
      runtimeReadiness.state,
      fault,
      workspace.workspaceId,
    ],
  );
  const runtimeData = useSessionRuntimeData({
    workspaceId: workspace.workspaceId,
    selectedSession:
      identity && !isStarting && !awaitsReopen
        ? {
            identity,
            runtimeProfileId: record.runtimeProfileId,
            selectedModel: chatState.selectedModel,
            sessionAssociation: { kind: "repository", workspaceId: workspace.workspaceId },
          }
        : null,
    runtimeDefinitions: runtime.allRuntimeDefinitions,
    runtimeReadinessState: runtimeReadiness.state,
    loadRuntimeCatalog: runtime.loadRepoRuntimeCatalog,
    readSessionTodos: operations.readSessionTodos,
    enabled: isActive,
  });
  const nextModel = useStartedSessionNextModel({
    workspaceId: workspace.workspaceId,
    sessionId: record.id,
    identity,
  });
  const modelTarget = useWorkspaceSessionModelTarget({
    workspaceId: workspace.workspaceId,
    enabled: isActive,
    record,
    identity,
    // A draft model that still saves shows over the saved record.
    selection:
      nextModel.selection ??
      (actions.pendingDraftModel ? actions.pendingDraftModel.selection : chatState.selectedModel),
    updateDraft: isStartupPending ? nextModel.choose : actions.updateDraftModel,
    update: actions.updateSessionModel,
  });
  const { catalog: modelCatalog, error: catalogError } = modelTarget;
  useSelectedSessionHistoryLoad({
    session: awaitsReopen ? null : activeSession,
    runtimeReadinessState: runtimeReadiness.state,
  });
  const contextError = useSelectedSessionContextLoad({
    session: isStarting || awaitsReopen ? null : activeSession,
    runtimeReadinessState: runtimeReadiness.state,
  });
  const picker = useWorkspaceSessionModelPicker(workspace.workspaceId, modelTarget);
  const runtimePresentation = useMemo(
    () =>
      resolveAgentChatRuntimePresentation({
        runtimeDefinitions: runtime.allRuntimeDefinitions,
        runtimeKind: record.runtimeKind,
      }),
    [runtime.allRuntimeDefinitions, record.runtimeKind],
  );
  const promptInput = useSessionPromptInput({
    checkout: access,
    enabled: isActive,
    runtimeKind: record.runtimeKind,
    runtimeProfileId: record.runtimeProfileId,
    workingDirectory: workspaceSessionReadDirectory(record),
    identity,
    runtimeReadinessState: runtimeReadiness.state,
    reusablePrompts,
  });
  const { support, skills } = promptInput;
  const contextUsage = useSelectedSessionContextUsage({
    contextUsage: session?.contextUsage,
    catalog: modelCatalog,
    selectedModelEntry: picker.selectedModelEntry,
  });
  const {
    readiness,
    transcript,
    retryError,
    subagentPendingApprovalCountBySessionKey,
    subagentPendingQuestionCountBySessionKey,
  } = useWorkspaceSessionTranscript({
    sessionId: record.id,
    workspace,
    state: chatState,
    identity,
    links: record.handoff?.links,
    skills: skills.skills,
    fault,
    runtimeReadiness,
    readModel,
    loadHistory: operations.loadAgentSessionHistory,
    suppressLoadingNotice: isStartupPending,
  });
  const descriptor =
    runtime.allRuntimeDefinitions.find((entry) => entry.kind === record.runtimeKind) ?? null;
  const assertCanSubmit = useWorkspaceConflictChatActions({
    workspace,
    record,
    session,
    actions,
    readiness: runtimeReadiness,
    readOnlyReason: chatState.isReadOnly ? chatState.readOnlyReason : null,
    onActionsReady,
  });
  const canInteract = canInteractWithWorkspaceSession({
    runtimeInteractionEnabled: readiness.interactionEnabled,
    observationReady: chatState.observationReady,
    recordsError,
    targetFault: chatState.targetFault,
  });
  // The end of the turn can be among the messages that a history read adds.
  const canResumeSession =
    canInteract &&
    !isAgentSessionTranscriptLoading(chatState.transcriptState) &&
    canResumeWorkspaceSession({
      identity,
      isStarting,
      awaitsTurn: isAwaitingReportedTurn(session),
      activityState: chatState.activityState,
      messages: session?.messages.items ?? [],
      runtimeDefinitions: runtime.allRuntimeDefinitions,
      runtimeKind: record.runtimeKind,
    });
  const approvalActions = useAgentSessionApprovalActions({
    sessionIdentity: identity,
    pendingApprovals: chatState.pendingApprovals,
    canReplyToApprovals: canInteract,
    replyAgentApproval: operations.replyAgentApproval,
  });
  const questionSessionScope = useMemo(
    () => ({ kind: "repository" as const, workspaceId: workspace.workspaceId }),
    [workspace.workspaceId],
  );
  const questionActions = useAgentSessionQuestionActions({
    sessionIdentity: identity,
    pendingQuestions: chatState.pendingQuestions,
    canAnswerQuestions: canInteract,
    answerAgentQuestion: operations.answerAgentQuestion,
    sessionScope: questionSessionScope,
  });
  const isWaitingInput = isAgentSessionBlockedOnInput(chatState);
  const speedBlockedReason = blockedSpeedReason(picker.speed);
  const { sendTarget } = actions;
  const target = useMemo(
    () =>
      sendTarget({
        canSend: canInteract,
        speedBlockedReason,
        assertCanSubmit,
      }),
    [assertCanSubmit, canInteract, sendTarget, speedBlockedReason],
  );
  const { messageDelivery, handoffModelPicker, pendingSendContext } =
    useWorkspaceSessionChatDelivery({
      workspace,
      checkout: access,
      record,
      modelPicker: picker.modelPicker,
      handoff,
      send: {
        identity,
        runtimeProfileId: record.runtimeProfileId,
        workspaceId: workspace.workspaceId,
        runtimeDescriptor: descriptor,
        modelCatalog,
        messages: session?.messages.items,
        runningTurnSelection: session?.runningTurnModel,
        isSessionWorking: chatState.isWorking,
        foregroundTurnActive: chatState.foregroundTurnActive,
        isWaitingInput,
        selectedModelDescriptor: picker.selectedModelEntry,
        draftRules: {
          reusablePrompts,
          supportsAttachments: support.supportsAttachments,
          sessionMentionScope,
        },
        sendAgentMessage: operations.sendAgentMessage,
        target,
        decorateParts: decorateOutgoingParts,
      },
    });
  const goalRow = useSessionGoalRow({
    workspaceId: workspace.workspaceId,
    identity,
    runtimeDescriptor: descriptor,
  });
  const goalRowScope = useSessionGoalRowScope(identity);
  const backgroundTasks = useSessionBackgroundTasks({
    workspaceId: workspace.workspaceId,
    identity,
  });
  const fork = useWorkspaceSessionFork({
    workspace,
    record,
    visible: isActive,
    disabledReason: sessionForkDisabledReason({
      runtimeReadiness,
      interactionEnabled: canInteract,
      readOnly: chatState.isReadOnly,
      readOnlyReason: chatState.readOnlyReason,
      error: recordsError,
      waitsForMergePublication: false,
    }),
  });
  const composer = useWorkspaceSessionComposer({
    state: chatState,
    identity,
    archived: record.archivedAt !== null,
    isStartupPending,
    actions,
    delivery: messageDelivery,
    goalRow,
    goalRowScope,
    backgroundTasks,
    pendingSend: pendingSendContext,
    draftPersistence,
    picker,
    modelPicker: handoffModelPicker,
    promptInput,
    contextUsage,
    stopSession: operations.stopAgentSession,
    pullRequestSource,
    sessionMentionScope,
    composerPrediction,
    canInteract,
  });
  const approvals = useMemo(
    () => ({
      canReply: canInteract,
      isSubmittingByRequestId: approvalActions.isSubmittingApprovalByRequestId,
      errorByRequestId: approvalActions.approvalReplyErrorByRequestId,
      onReply: approvalActions.onReplyApproval,
    }),
    [
      approvalActions.approvalReplyErrorByRequestId,
      approvalActions.isSubmittingApprovalByRequestId,
      approvalActions.onReplyApproval,
      canInteract,
    ],
  );
  const pendingQuestions = useMemo(
    () => ({
      canSubmit: canInteract,
      isSubmittingByRequestId: questionActions.isSubmittingQuestionByRequestId,
      onSubmit: questionActions.onSubmitQuestionAnswers,
    }),
    [
      canInteract,
      questionActions.isSubmittingQuestionByRequestId,
      questionActions.onSubmitQuestionAnswers,
    ],
  );
  const {
    isResumingSession,
    resumeSessionError,
    resumeInterruptedTurn,
    cancelUsageLimitAutoResume,
  } = actions;
  const interruptedTurnResume = useMemo(
    () =>
      buildWorkspaceInterruptedTurnResume({
        canResume: canResumeSession,
        identity,
        session,
        actions: {
          isResumingSession,
          resumeSessionError,
          resumeInterruptedTurn,
          cancelUsageLimitAutoResume,
        },
      }),
    [
      canResumeSession,
      cancelUsageLimitAutoResume,
      identity,
      isResumingSession,
      resumeInterruptedTurn,
      resumeSessionError,
      session,
    ],
  );
  const surface = useAgentChatSurfaceModel({
    transcript,
    chatSettings,
    modelCatalog,
    sessionAuxiliaryError: firstError([
      retryError,
      actions.error,
      recordsError,
      fault?.message,
      chatState.statusUnavailableReason,
      contextError,
      runtimeData.contextError,
      runtimeData.runtimePolicyError,
      runtimeData.todosError,
      catalogError,
      canResumeSession ? null : actions.persistentResumeError,
    ]),
    interactionEnabled: canInteract,
    runtimePresentation,
    emptyState: null,
    pendingApprovalRequests: chatState.pendingApprovals,
    pendingQuestionRequests: chatState.pendingQuestions,
    todos: runtimeData.todos,
    sessionAccentColor: resolveAgentSessionAccentColor({ runtimeKind: record.runtimeKind }),
    subagentPendingApprovalCountBySessionKey,
    subagentPendingQuestionCountBySessionKey,
    approvals,
    pendingQuestions,
    interruptedTurnResume,
    composer,
  });
  return { surface, fork, pendingFirstMessage };
}

export function WorkspaceSessionChat(props: WorkspaceSessionChatProps): ReactElement {
  const { workspace, record } = props;
  const { surface, fork, pendingFirstMessage } = useWorkspaceSessionChatSurface(props);
  const composerRef = useRef<AgentChatComposerHandle | null>(null);
  useContinuedDraftComposer(record.id, composerRef);
  const topContent = useMemo(
    () => (
      <InlineStartup
        scope={{
          kind: "workspace",
          workspaceId: workspace.workspaceId,
          sessionId: record.id,
        }}
      />
    ),
    [record.id, workspace.workspaceId],
  );
  const model = useMemo(
    () => ({
      ...surface,
      thread: {
        ...surface.thread,
        threadKey: `workspace-session:${record.id}`,
        topContent,
        pendingFirstMessage,
        forkActions: fork.actions,
        forkDialog: fork.dialog,
      },
    }),
    [fork.actions, fork.dialog, pendingFirstMessage, record.id, surface, topContent],
  );
  return (
    <LocalImageReadsEnabledContext value={props.isActive}>
      <AgentChatSurface model={model} composerRef={composerRef} />
    </LocalImageReadsEnabledContext>
  );
}
