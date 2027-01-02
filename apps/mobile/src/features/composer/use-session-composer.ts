import { createScopedChatDraftPersistence } from "@openducktor/frontend-core/sessions/composer/scoped-chat-draft-persistence";
import { useStartedSessionNextModel } from "@openducktor/frontend-core/sessions/startup/use-chat-start";
import { useCompactHeight, useFontScale } from "@/ui/window-metrics";
import { useSessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import type { PullRequestPickerSource } from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import { useSessionBackgroundTasks } from "@openducktor/frontend-core/sessions/background-tasks/use-session-background-tasks";
import { useSessionGoalRow } from "@openducktor/frontend-core/sessions/goals/use-agent-session-goal-row";
import type { AgentMessageSubmitMode, HandoffNativeSession } from "@openducktor/contracts";
import { sessionModelDescriptor } from "@openducktor/core";
import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { InlineCommentOwner } from "@openducktor/frontend-core/drafts/inline-comment-owner";
import { matchesAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import { getAgentSessionWaitingInputPlaceholder } from "@openducktor/frontend-core/lib/agent-session-waiting-input";
import {
  createAgentStudioChatDraftPersistence,
  taskDraftSession,
} from "@openducktor/frontend-core/sessions/composer/agent-studio-chat-draft";
import {
  type ComposerPolicyModel,
  useComposerPolicy,
} from "@openducktor/frontend-core/sessions/composer/agent-chat-composer-policy";
import { useSessionPromptInput } from "@openducktor/frontend-core/sessions/composer/prompt-input/use-session-prompt-input";
import { useAgentChatComposerDraftState } from "@openducktor/frontend-core/sessions/composer/use-agent-chat-composer-draft-state";
import { useAgentChatComposerSubmit } from "@openducktor/frontend-core/sessions/composer/use-agent-chat-composer-submit";
import { useAgentStudioChatSettings } from "@openducktor/frontend-core/sessions/composer/use-agent-studio-chat-settings";
import { useChatPendingItems } from "@openducktor/frontend-core/sessions/composer/use-chat-pending-items";
import { createWorkspaceSessionChatDraftPersistence } from "@openducktor/frontend-core/sessions/composer/workspace-session-chat-draft";
import { findRunningTurnMessage } from "@openducktor/frontend-core/sessions/model-selection/model-selection-options";
import { useAgentOperationsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { hasOngoingWork } from "@openducktor/frontend-core/sessions/send/agent-chat-steering";
import {
  useAgentChatSend,
  type AgentChatSendTarget,
} from "@openducktor/frontend-core/sessions/send/use-agent-chat-send";
import type {
  AgentChatMessage,
  AgentSessionState,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import { useCallback, useMemo, useState } from "react";
import { draftFlushVisibility } from "@/composition/app-visibility";
import { useCommandGate } from "@/host-session/active-session-context";
import { type SessionTarget, useSessionScreen } from "@/features/session/session-target";
import { useSessionFacts } from "@/features/session/use-session-facts";
import { useSessionRuntimeInfo } from "@/features/session/use-session-runtime-info";
import { useSessionSelector } from "@openducktor/frontend-core/sessions/use-session-selector";
import type { ComposerFailure } from "@openducktor/frontend-core/sessions/composer/composer-failure";
import { useSessionComposerPrediction } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import { composerFieldText } from "./composer-presentation";
import { predictionFieldText } from "./composer-prediction";
import { useComposerDraftEditor } from "./use-composer-draft-editor";
import { useSessionMentions } from "./use-session-mentions";
import { sessionAddressOfTarget } from "@/features/session/session-visible-target";

type ComposerSessionFacts = {
  runningTurnSelection: AgentSessionState["runningTurnModel"];
  /** The latest user message that names a model: it started or joined the running turn. */
  runningTurnMessage: AgentChatMessage | null;
  waitingInputPlaceholder: string | null;
};

const NO_FACTS: ComposerSessionFacts = Object.freeze({
  runningTurnSelection: undefined,
  runningTurnMessage: null,
  waitingInputPlaceholder: null,
});

const selectComposerFacts = (session: AgentSessionState | null): ComposerSessionFacts => {
  if (!session) return NO_FACTS;
  return {
    runningTurnSelection: session.runningTurnModel,
    runningTurnMessage: findRunningTurnMessage(session.messages.items),
    waitingInputPlaceholder: getAgentSessionWaitingInputPlaceholder(session),
  };
};

/**
 * A pending request, an archived chat, or a settings read shows in the placeholder. An offered
 * prediction takes its place.
 */
const readFieldText = (
  policy: ReturnType<typeof useComposerPolicy>,
  model: Parameters<typeof composerFieldText>[1],
  firstHintOnly: boolean,
) =>
  policy.prediction
    ? predictionFieldText(policy.prediction.text)
    : composerFieldText(policy, model, firstHintOnly);

const EMPTY_MESSAGES: readonly AgentChatMessage[] = [];
const noop = (): void => {};

const inlineCommentOwnerOf = (target: SessionTarget): InlineCommentOwner | null => {
  const { workspaceId } = target.workspace;
  if (target.sideChat) return null;
  if (target.owner.kind === "task")
    return { kind: "task", workspaceId, taskId: target.owner.taskId };
  if (target.owner.kind === "chat") {
    return { kind: "workspace_session", workspaceId, sessionId: target.owner.record.id };
  }
  return null;
};

const RECIPIENT_CHANGED =
  "The session of this composer changed. Open the session again to send your draft.";

/** The draft of a composer, saved for its chat or for its task session. */
const useComposerDraft = (target: SessionTarget, taskChatFirst?: HandoffNativeSession) => {
  const { drafts } = useClientConnection();
  const { identity, workspace, owner } = target;
  const chatRecordId = owner.kind === "chat" ? owner.record.id : null;
  const taskId = owner.kind === "task" ? owner.taskId : null;
  const persistence = useMemo(() => {
    if (chatRecordId) {
      return createWorkspaceSessionChatDraftPersistence(
        drafts.chat,
        workspace.workspaceId,
        chatRecordId,
        identity.runnerId,
      );
    }
    if (taskId) {
      return createAgentStudioChatDraftPersistence({
        drafts: drafts.chat,
        workspaceId: workspace.workspaceId,
        taskId,
        session: taskDraftSession(identity, taskChatFirst),
      });
    }
    // Only a read-only session has no owner, so its composer saves no draft.
    const { workspaceId } = workspace;
    return createScopedChatDraftPersistence(
      drafts.chat,
      drafts.chat.openMemoryDraft(workspaceId, target.sessionKey),
      null,
    );
  }, [chatRecordId, drafts.chat, identity, target.sessionKey, taskChatFirst, taskId, workspace]);
  const draftScope = useMemo(() => ({ key: persistence.targetKey, persistence }), [persistence]);
  const draftState = useAgentChatComposerDraftState({
    scope: draftScope,
    visibility: draftFlushVisibility,
  });
  return { draftScope, draftState };
};

function useComposerHandoff(
  target: SessionTarget,
  readOnly: boolean,
  task: NonNullable<ReturnType<typeof useTaskRuntimeHandoff>>["chat"] | null,
) {
  const { identity, owner, workspace, handoffSource } = target;
  const chat =
    owner.kind === "chat"
      ? {
          kind: "workspace_session" as const,
          workspaceId: workspace.workspaceId,
          sessionId: owner.record.id,
        }
      : task;
  return useRuntimeHandoff(readOnly ? null : chat, handoffSource ?? identity);
}

/** The model of the next message. A chat can also show before its live session loads. */
function useShownModel(
  { owner, workspace, identity }: SessionTarget,
  sessionModel: ReturnType<typeof useSessionFacts>["selectedModel"],
) {
  const record = owner.kind === "chat" ? owner.record : null;
  // A chat that just started takes the model that the user chose during its start.
  const { selection } = useStartedSessionNextModel({
    workspaceId: workspace.workspaceId,
    sessionId: record?.id ?? null,
    identity,
  });
  return selection ?? sessionModel ?? record?.selectedModel ?? null;
}

/**
 * The send state of the session composer: the draft, the composer policy, the prompt input
 * catalogs, the Message Queue, the pending review comments, and the last failure. The draft
 * stays editable while the host is not connected; send follows the command gate.
 */
export function useSessionComposer({ onSent }: { onSent: () => void }) {
  const { target, interaction } = useSessionScreen();
  const gate = useCommandGate();
  const operations = useAgentOperationsContext();
  const { allRuntimeDefinitions: runtimeDefinitions } = useRuntimeAvailabilityContext(
    target.identity.runnerId,
  );
  const facts = useSessionFacts();
  const composerFacts = useSessionSelector(target.identity, selectComposerFacts);
  const runtimeInfo = useSessionRuntimeInfo();
  const composerPrediction = useSessionComposerPrediction(target.identity);
  const settings = useAgentStudioChatSettings({ workspaceName: target.workspace.workspaceName });
  const { identity, owner } = target;
  const archived = owner.kind === "chat" && owner.record.archivedAt !== null;
  // An archived chat is read-only too.
  const readOnly = target.readOnly || archived;
  const workspaceScope = { workspaceId: target.workspace.workspaceId };
  const taskHandoff = useTaskRuntimeHandoff(
    owner.kind === "task" ? { ...workspaceScope, taskId: owner.taskId, role: owner.role } : null,
    identity,
  );
  const descriptor =
    runtimeDefinitions.find((definition) => definition.kind === identity.runtimeKind) ?? null;
  const promptInput = useSessionPromptInput({
    checkout: target.checkout,
    runtimeKind: identity.runtimeKind,
    runtimeProfileId: target.runtimeProfileId,
    workingDirectory:
      owner.kind === "chat"
        ? owner.record.executionTarget.workingDirectory
        : identity.workingDirectory,
    identity,
    enabled: !target.worktreeUnavailable,
    runtimeReadinessState: interaction.runtimeReadiness.state,
    reusablePrompts: settings.reusablePrompts,
  });
  const modelCatalog = runtimeInfo.modelCatalog;
  const selectedModel = useShownModel(target, facts.selectedModel);
  const selectedModelDescriptor = useMemo(
    () => sessionModelDescriptor(modelCatalog, selectedModel),
    [selectedModel, modelCatalog],
  );
  const runningTurnMessages = useMemo(
    () => (composerFacts.runningTurnMessage ? [composerFacts.runningTurnMessage] : EMPTY_MESSAGES),
    [composerFacts.runningTurnMessage],
  );

  const { draftScope, draftState } = useComposerDraft(target, taskHandoff?.chat.first);

  const [failure, setFailure] = useState<ComposerFailure | null>(null);
  const { canInteract } = interaction;
  const sendTarget = useMemo(
    (): AgentChatSendTarget => ({
      canSend: () => canInteract,
      // The composer belongs to one session, and `resolve` binds it. A send that the user leaves
      // during its attachment upload still reaches that session, so the recipient never changes.
      capture: () => () => true,
      resolve: async () => ({
        identity,
        sendOptions: {
          assertCanSubmit: (session) => {
            if (!matchesAgentSessionIdentity(session, identity)) throw new Error(RECIPIENT_CHANGED);
          },
        },
      }),
    }),
    [canInteract, identity],
  );
  const handoff = useComposerHandoff(target, readOnly, taskHandoff?.chat ?? null);
  const sessionMentionScope = useSessionMentionScope(
    target.workspace.workspaceId,
    sessionAddressOfTarget(target),
    identity.workingDirectory,
    identity.runnerId,
  );
  const delivery = useAgentChatSend({
    identity,
    runtimeProfileId: target.runtimeProfileId,
    workspaceId: target.workspace.workspaceId,
    runtimeDescriptor: descriptor,
    modelCatalog,
    messages: runningTurnMessages,
    runningTurnSelection: composerFacts.runningTurnSelection,
    isSessionWorking: facts.isWorking,
    foregroundTurnActive: facts.foregroundTurnActive,
    isWaitingInput: facts.isWaitingInput,
    selectedModelDescriptor,
    draftRules: {
      reusablePrompts: settings.reusablePrompts,
      supportsAttachments: promptInput.support.supportsAttachments,
      sessionMentionScope,
    },
    sendAgentMessage: operations.sendAgentMessage,
    target: sendTarget,
    handoff,
  });
  const goalRow = useSessionGoalRow({
    workspaceId: target.workspace.workspaceId,
    identity,
    runtimeDescriptor: descriptor,
  });
  const backgroundTasks = useSessionBackgroundTasks({
    workspaceId: target.workspace.workspaceId,
    identity,
  });
  const inlineCommentOwner = useMemo(() => inlineCommentOwnerOf(target), [target]);
  const chatItems = useChatPendingItems({
    commentOwner: inlineCommentOwner,
    // The phone cannot cite passages, so no citations go with its messages.
    citationOwner: null,
    onSend: delivery.onSend,
    visibility: draftFlushVisibility,
  });
  const chatItemsOnSend = chatItems.onSend;
  const sendDraft = useCallback(
    (draft: AgentChatComposerDraft, mode: AgentMessageSubmitMode) => {
      setFailure(null);
      return chatItemsOnSend(draft, mode);
    },
    [chatItemsOnSend],
  );

  const settingsReady = settings.chatSettings !== null;
  const primaryMode: AgentMessageSubmitMode = settings.chatSettings?.steerMessagesByDefault
    ? "steer"
    : "default";
  const workspaceId = target.workspace.workspaceId;
  const taskId = target.owner.kind === "task" ? target.owner.taskId : undefined;
  const pullRequestSource = useMemo<PullRequestPickerSource | null>(
    () =>
      hasRepository({ workspaceId })
        ? { workspace: { workspaceId, targetRunnerId: target.identity.runnerId }, taskId }
        : null,
    [taskId, workspaceId, target.identity.runnerId],
  );
  const policyModel: ComposerPolicyModel = {
    selectedModelDescriptor,
    runningTurnModel: delivery.runningTurnModel,
    isSessionWorking: facts.isWorking,
    foregroundTurnActive: facts.foregroundTurnActive,
    // `canSend` blocks a send while the session gets ready.
    isStarting: false,
    isInteractionEnabled: !readOnly,
    isReadOnly: readOnly,
    canSend: delivery.canSend,
    isSettling: interaction.settling,
    isWaitingInput: facts.isWaitingInput,
    isResumingSession: false,
    speed: null,
    pendingSendItems:
      chatItems.pendingSendItems.length > 0 ? chatItems.pendingSendItems : undefined,
    typedGoalIsCommand: delivery.typedGoalIsCommand,
    supportsAttachments: promptInput.support.supportsAttachments,
    steerBlockedReason: delivery.steerBlockedReason,
    supportsFileSearch: promptInput.support.supportsFileSearch,
    supportsSubagentReferences: promptInput.support.supportsSubagentReferences,
    sessionMentionScope,
    // Reusable prompts of the host settings are slash commands too, as on desktop.
    supportsSlashCommands: promptInput.slashCommands.supportsSlashCommands,
    supportsSkillReferences: promptInput.support.supportsSkillReferences,
    pullRequestSource,
    readOnlyReason: archived ? "This session is archived. Restore it to send messages." : null,
    waitingInputPlaceholder: composerFacts.waitingInputPlaceholder,
    messageQueue: delivery.messageQueue,
    goalRow,
    composerPrediction,
  };
  const policy = useComposerPolicy({
    model: policyModel,
    handoffSelection: handoff.selection,
    draft: draftState.draft,
    primaryMode,
    settingsReady,
    steerShortcutLabel: null,
  });
  const fontScale = useFontScale();
  const fieldText = readFieldText(policy, policyModel, useCompactHeight());

  const sessionMentions = useSessionMentions(sessionMentionScope, draftState.draft);
  const editor = useComposerDraftEditor({
    fontScale,
    draft: draftState.draft,
    commitDraft: draftState.commitDraft,
    sessionMentions,
    prediction: policy.prediction,
  });
  const submit = useAgentChatComposerSubmit({
    model: {
      isSessionWorking: facts.isWorking,
      foregroundTurnActive: facts.foregroundTurnActive,
      typedGoalIsCommand: delivery.typedGoalIsCommand,
      onSend: sendDraft,
      draftScope,
      steerBlockedReason: delivery.steerBlockedReason,
      runningTurnModel: delivery.runningTurnModel,
      handoff: delivery.handoff,
      composerPrediction,
    },
    draftState,
    draftRef: editor.draftRef,
    settingsReady,
    sendInputBlocked: policy.sendInputBlocked,
    defaultSendDisabled: policy.defaultSendDisabled,
    reportError: setFailure,
    // The editor keeps one input and moves its caret for a draft that it did not write itself.
    onDraftReplaced: noop,
    onSent,
  });

  return {
    pullRequestSource,
    target,
    gateOpen: gate.open,
    canInteract: canInteract && !handoff.blocked,
    readOnly,
    blockedReason: interaction.blockedReason,
    draft: draftState.draft,
    editor,
    sessionMentions,
    policy,
    fieldText,
    primaryMode,
    turnActive: hasOngoingWork({
      foregroundTurnActive: facts.foregroundTurnActive,
      isSessionWorking: facts.isWorking,
      goalRow,
    }),
    submit,
    delivery,
    goalRow,
    backgroundTasks,
    promptInput,
    /** The pending review comments that go with the next message. */
    pendingSendItems: chatItems.pendingSendItems,
    /** The task or chat whose Changes hold the review comments of this composer. */
    commentOwner: inlineCommentOwner,
    selectedModelDescriptor,
    modelCatalog,
    selectedModel,
    // As on desktop, a read-only or archived session keeps the model fixed.
    // A running turn and pending input keep it open.
    modelOptionsDisabled: readOnly || handoff.blocked,
    isWorking: facts.isWorking,
    foregroundTurnActive: facts.foregroundTurnActive,
    isWaitingInput: facts.isWaitingInput,
    settingsLoadError: settings.chatSettingsLoadError,
    retrySettings: settings.retryChatSettingsLoad,
    failure,
    dismissFailure: () => setFailure(null),
  };
}

export type SessionComposerModel = ReturnType<typeof useSessionComposer>;
import { useTaskRuntimeHandoff } from "@openducktor/frontend-core/sessions/send/use-task-runtime-handoff";
import { useRuntimeHandoff } from "@openducktor/frontend-core/sessions/send/runtime-handoff";
