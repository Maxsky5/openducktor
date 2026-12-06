import type { PullRequestPickerSource } from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import { useSessionBackgroundTasks } from "@openducktor/frontend-core/sessions/background-tasks/use-session-background-tasks";
import { useSessionGoalRow } from "@openducktor/frontend-core/sessions/goals/use-agent-session-goal-row";
import type { AgentMessageSubmitMode } from "@openducktor/contracts";
import { findCatalogModel } from "@openducktor/core";
import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { InlineCommentOwner } from "@openducktor/frontend-core/drafts/inline-comment-owner";
import { matchesAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import { getAgentSessionWaitingInputPlaceholder } from "@openducktor/frontend-core/lib/agent-session-waiting-input";
import { useAsyncActivityTracker } from "@openducktor/frontend-core/lib/use-async-activity-tracker";
import { createAgentStudioChatDraftPersistence } from "@openducktor/frontend-core/sessions/composer/agent-studio-chat-draft";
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
import { useSessionSelector } from "@/features/session/use-session-selector";
import { chatCitationOwnerOf } from "@/features/session/citations/citation-owner";
import { usePublishCitationOwnerKey } from "@/features/session/citations/session-citation-slots";
import type { ComposerFailure } from "@openducktor/frontend-core/sessions/composer/composer-failure";
import { composerFieldText } from "./composer-presentation";
import { useComposerDraftEditor } from "./use-composer-draft-editor";

type ComposerSessionFacts = {
  /** The latest user message that names a model: it started or joined the running turn. */
  runningTurnMessage: AgentChatMessage | null;
  waitingInputPlaceholder: string | null;
};

const NO_FACTS: ComposerSessionFacts = Object.freeze({
  runningTurnMessage: null,
  waitingInputPlaceholder: null,
});

const selectComposerFacts = (session: AgentSessionState | null): ComposerSessionFacts => {
  if (!session) return NO_FACTS;
  return {
    runningTurnMessage: findRunningTurnMessage(session.messages.items),
    waitingInputPlaceholder: getAgentSessionWaitingInputPlaceholder(session),
  };
};

const EMPTY_MESSAGES: readonly AgentChatMessage[] = [];
const noop = (): void => {};

const inlineCommentOwnerOf = (target: SessionTarget): InlineCommentOwner | null => {
  const { workspaceId } = target.workspace;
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
const useComposerDraft = (target: SessionTarget, taskChatAnchor?: SessionTarget["identity"]) => {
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
      );
    }
    if (taskId) {
      return createAgentStudioChatDraftPersistence({
        drafts: drafts.chat,
        workspaceId: workspace.workspaceId,
        taskId,
        session: taskChatAnchor ?? identity,
      });
    }
    return null;
  }, [chatRecordId, drafts.chat, identity, taskChatAnchor, taskId, workspace.workspaceId]);
  const draftScope = useMemo(
    () => ({ key: persistence?.targetKey ?? target.sessionKey, persistence }),
    [persistence, target.sessionKey],
  );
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
  const { identity, owner, workspace, repoPath, handoffSource } = target;
  const chat =
    owner.kind === "chat"
      ? {
          kind: "workspace_session" as const,
          workspaceId: workspace.workspaceId,
          repoPath,
          sessionId: owner.record.id,
        }
      : task;
  return useRuntimeHandoff(readOnly ? null : chat, handoffSource ?? identity);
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
  const { allRuntimeDefinitions } = useRuntimeAvailabilityContext();
  const facts = useSessionFacts();
  const composerFacts = useSessionSelector(target.identity, selectComposerFacts);
  const runtimeInfo = useSessionRuntimeInfo();
  const settings = useAgentStudioChatSettings({ workspaceRepoPath: target.repoPath });
  const { identity, owner } = target;
  const archived = owner.kind === "chat" && owner.record.archivedAt !== null;
  // An archived chat is read-only too.
  const readOnly = target.readOnly || archived;
  const workspaceScope = { workspaceId: target.workspace.workspaceId, repoPath: target.repoPath };
  const taskHandoff = useTaskRuntimeHandoff(
    owner.kind === "task" ? { ...workspaceScope, taskId: owner.taskId, role: owner.role } : null,
    identity,
  );
  const descriptor =
    allRuntimeDefinitions.find((definition) => definition.kind === identity.runtimeKind) ?? null;
  const promptInput = useSessionPromptInput({
    repoPath: target.repoPath,
    runtimeKind: identity.runtimeKind,
    runtimeProfileId: target.runtimeProfileId,
    workingDirectory:
      owner.kind === "chat"
        ? owner.record.executionTarget.workingDirectory
        : identity.workingDirectory,
    identity,
    runtimeReadinessState: interaction.runtimeReadiness.state,
    reusablePrompts: settings.reusablePrompts,
  });
  const modelCatalog = runtimeInfo.modelCatalog;
  const selectedModelDescriptor = useMemo(
    () => findCatalogModel(modelCatalog, facts.selectedModel),
    [facts.selectedModel, modelCatalog],
  );
  const runningTurnMessages = useMemo(
    () => (composerFacts.runningTurnMessage ? [composerFacts.runningTurnMessage] : EMPTY_MESSAGES),
    [composerFacts.runningTurnMessage],
  );

  const { draftScope, draftState } = useComposerDraft(target, taskHandoff?.chat.first);

  const [failure, setFailure] = useState<ComposerFailure | null>(null);
  const activity = useAsyncActivityTracker();
  const { canInteract } = interaction;
  const draftKey = draftScope.key;
  const sendTarget = useMemo(
    (): AgentChatSendTarget => ({
      activity,
      activityKey: target.sessionKey,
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
      // The draft comes back, and the submit reports the failure in the notice above the composer.
      onFailure: (cause) => ({
        kind: "recover_draft",
        originKey: draftKey,
        recoveryKey: draftKey,
        error: cause,
      }),
    }),
    [activity, canInteract, draftKey, identity, target.sessionKey],
  );
  const handoff = useComposerHandoff(target, readOnly, taskHandoff?.chat ?? null);
  const delivery = useAgentChatSend({
    identity,
    repoPath: target.repoPath,
    runtimeDescriptor: descriptor,
    modelCatalog,
    messages: runningTurnMessages,
    isSessionWorking: facts.isWorking,
    foregroundTurnActive: facts.foregroundTurnActive,
    isWaitingInput: facts.isWaitingInput,
    selectedModelDescriptor,
    draftRules: {
      reusablePrompts: settings.reusablePrompts,
      supportsAttachments: promptInput.support.supportsAttachments,
    },
    sendAgentMessage: operations.sendAgentMessage,
    target: sendTarget,
    handoff,
  });
  const goalRow = useSessionGoalRow({
    repoPath: target.repoPath,
    identity,
    runtimeDescriptor: descriptor,
  });
  const backgroundTasks = useSessionBackgroundTasks({ repoPath: target.repoPath, identity });
  // The citations use the chat of the draft.
  const taskChatAnchor = taskHandoff?.chat.first;
  const citationOwner = useMemo(
    () => chatCitationOwnerOf(target, taskChatAnchor),
    [target, taskChatAnchor],
  );
  const inlineCommentOwner = useMemo(() => inlineCommentOwnerOf(target), [target]);
  const chatItems = useChatPendingItems({
    commentOwner: inlineCommentOwner,
    citationOwner,
    onSend: delivery.onSend,
    visibility: draftFlushVisibility,
  });
  // The transcript adds citations only while this chat can send a message.
  usePublishCitationOwnerKey(readOnly ? null : chatItems.citationOwnerKey);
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
  const pullRequestSource = useMemo<PullRequestPickerSource>(
    () => ({ workspace: { workspaceId, repoPath: target.repoPath }, taskId }),
    [target.repoPath, taskId, workspaceId],
  );
  const policyModel: ComposerPolicyModel = {
    selectedModelDescriptor,
    runningTurnModel: delivery.runningTurnModel,
    isSessionWorking: facts.isWorking,
    foregroundTurnActive: facts.foregroundTurnActive,
    isSending: delivery.isSending,
    isStarting: interaction.isPreparing,
    isInteractionEnabled: !readOnly,
    isReadOnly: readOnly,
    canSend: delivery.canSend,
    isWaitingInput: facts.isWaitingInput,
    isResumingSession: false,
    speed: null,
    pendingSendItems:
      chatItems.pendingSendItems.length > 0 ? chatItems.pendingSendItems : undefined,
    supportsAttachments: promptInput.support.supportsAttachments,
    steerBlockedReason: delivery.steerBlockedReason,
    supportsFileSearch: promptInput.support.supportsFileSearch,
    supportsSubagentReferences: promptInput.support.supportsSubagentReferences,
    // Reusable prompts of the host settings are slash commands too, as on desktop.
    supportsSlashCommands: promptInput.slashCommands.supportsSlashCommands,
    supportsSkillReferences: promptInput.support.supportsSkillReferences,
    pullRequestSource,
    readOnlyReason: archived ? "This session is archived. Restore it to send messages." : null,
    waitingInputPlaceholder: composerFacts.waitingInputPlaceholder,
    messageQueue: delivery.messageQueue,
    goalRow,
  };
  const policy = useComposerPolicy({
    model: policyModel,
    handoffSelection: handoff.selection,
    draft: draftState.draft,
    primaryMode,
    settingsReady,
    steerShortcutLabel: null,
  });
  // A pending request, an archived chat, or a settings read shows in the placeholder.
  const fieldText = composerFieldText({
    placeholder: policy.placeholder,
    hints: policy.placeholderHints,
    supportsFileSearch: promptInput.support.supportsFileSearch,
    supportsSubagentReferences: promptInput.support.supportsSubagentReferences,
    supportsSlashCommands: promptInput.slashCommands.supportsSlashCommands,
    supportsSkillReferences: promptInput.support.supportsSkillReferences,
    supportsPullRequestReferences: true,
  });

  const editor = useComposerDraftEditor({
    draft: draftState.draft,
    commitDraft: draftState.commitDraft,
  });
  const submit = useAgentChatComposerSubmit({
    model: {
      isSessionWorking: facts.isWorking,
      foregroundTurnActive: facts.foregroundTurnActive,
      onSend: sendDraft,
      draftScope,
      steerBlockedReason: delivery.steerBlockedReason,
      runningTurnModel: delivery.runningTurnModel,
      handoff: delivery.handoff,
    },
    draftState,
    draftRef: editor.draftRef,
    settingsReady,
    sendInputBlocked: policy.sendInputBlocked,
    defaultSendDisabled: policy.defaultSendDisabled,
    reportError: setFailure,
    // The editor keeps one input and moves its caret for a draft that it did not write itself.
    onDraftReplaced: noop,
    onSettledInScope: onSent,
  });

  return {
    pullRequestSource,
    target,
    gateOpen: gate.open,
    canInteract: canInteract && !handoff.blocked,
    blockedReason: interaction.blockedReason,
    draft: draftState.draft,
    editor,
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
    /** The pending groups that go with the next message: review comments, then citations. */
    pendingSendItems: chatItems.pendingSendItems,
    /** The key of the chat whose next message carries the pending citations, or null. */
    citationOwnerKey: chatItems.citationOwnerKey,
    /** The task or chat whose Changes hold the review comments of this composer. */
    commentOwner: inlineCommentOwner,
    selectedModelDescriptor,
    modelCatalog,
    selectedModel: facts.selectedModel,
    // As on desktop, a read-only or archived session and a send in progress keep the model fixed.
    // A running turn and pending input keep it open.
    modelOptionsDisabled: readOnly || delivery.isSending || handoff.blocked,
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
