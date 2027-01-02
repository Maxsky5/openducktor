import { useWorkspaceDraftRunner } from "@openducktor/frontend-core/workspace-sessions/create/use-workspace-draft-runner";
import type { WorkspaceRecord, WorkspaceSession } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { type AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftHasMeaningfulContent } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { useChatStart } from "@openducktor/frontend-core/sessions/startup/use-chat-start";
import { useDraftStartupPending } from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import { useWorkspaceSessionChatDraftPersistence } from "@openducktor/frontend-core/sessions/composer/workspace-session-chat-draft";
import type { WorkspaceSessionDraft } from "@openducktor/frontend-core/drafts/new-workspace-session-draft-store";
import { useDraftViewLease } from "@openducktor/frontend-core/drafts/use-new-workspace-session-drafts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  type ComposerPolicyModel,
  useComposerPolicy,
} from "@openducktor/frontend-core/sessions/composer/agent-chat-composer-policy";
import { useAgentChatComposerDraftState } from "@openducktor/frontend-core/sessions/composer/use-agent-chat-composer-draft-state";
import { useWorkspaceSessionDraftCore } from "@openducktor/frontend-core/workspace-sessions/create/use-workspace-session-draft-core";
import { useSessionWorkspaceChoices } from "@openducktor/frontend-core/workspaces/use-no-project";
import { useNavigation, useRouter } from "expo-router";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFeedbackStore } from "@/app-shell/app-services";
import { draftFlushVisibility } from "@/composition/app-visibility";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import {
  composerCardState,
  composerFieldText,
  composerModelText,
} from "@/features/composer/composer-presentation";
import { handOverComposerFocus } from "@/features/composer/composer-focus-handover";
import {
  agentSessionIdentityKey,
  toAgentSessionIdentity,
} from "@openducktor/frontend-core/lib/agent-session-identity";
import { workspaceSessionIdentity } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { useSessionMentions } from "@/features/composer/use-session-mentions";
import { useComposerDraftEditor } from "@/features/composer/use-composer-draft-editor";
import { useComposerInteractions } from "@/features/composer/use-composer-interactions";
import { useCommandGate } from "@/host-session/active-session-context";
import { closeScreen } from "@/navigation/close-screen";
import { routes, SINGLE_SHEET, startedDraftSessionRoute } from "@/navigation/routes";
import { haptics } from "@/ui/haptics";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { useCompactHeight, useFontScale } from "@/ui/window-metrics";
import { whenTypingPauses } from "./typing-pause";
import { resolveNewChatModelReadiness, toNewChatModel } from "./use-new-chat-model";
import { useDiscardWorkspaceDraft } from "./use-open-workspace-chat";

export type SavedUnboundState = {
  record: WorkspaceSession;
  attemptId: string;
  submittedComposer: AgentChatComposerDraft | null;
};

export type NewChatDraftViewProps = {
  workspace: WorkspaceRecord;
  draft: WorkspaceSessionDraft;
  onSavedUnbound: (recovery: SavedUnboundState) => void;
  /** The session takes the place of this screen now. The composer keeps the draft of the session. */
  opensSession: boolean;
  onOpenSession: () => void;
};

export function useNewChatDraftController({
  workspace,
  draft,
  onSavedUnbound,
  opensSession,
  onOpenSession,
}: NewChatDraftViewProps) {
  const connection = useClientConnection();
  const draftStore = connection.drafts.newWorkspaceSessions;
  const { feedback } = useFeedbackStore();
  const workspaces = useSessionWorkspaceChoices(useMobileWorkspaces().workspaces);
  const runner = useWorkspaceDraftRunner(workspace, draft);
  const { choice, checkout, target } = runner;
  const gate = useCommandGate();
  const navigation = useNavigation();
  const router = useRouter();
  const discardDraft = useDiscardWorkspaceDraft();

  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const isModelSheetOpen = useRef(false);
  useLayoutEffect(() => {
    isModelSheetOpen.current = modelSheetOpen;
  }, [modelSheetOpen]);
  const handedOffRef = useRef(false);
  const isHandedOff = useCallback(() => handedOffRef.current, []);
  const markHandedOff = useCallback(() => {
    handedOffRef.current = true;
  }, []);

  const draftId = draft.id;
  useDraftViewLease(draftId, true);

  const composerPersistence = useMemo(
    () => draftStore.composerPersistence(draftId),
    [draftId, draftStore],
  );
  // After the send, the composer writes the next message, in the draft of the session that starts.
  const nextPersistence = useWorkspaceSessionChatDraftPersistence(workspace.workspaceId, draftId);
  const isSubmitting = useChatStart(draftId) !== null;
  const isAttemptPending = useDraftStartupPending(draftId);
  const persistence =
    isSubmitting || isAttemptPending || opensSession ? nextPersistence : composerPersistence;
  const draftScope = useMemo(() => ({ key: persistence.targetKey, persistence }), [persistence]);
  const draftState = useAgentChatComposerDraftState({
    scope: draftScope,
    visibility: draftFlushVisibility,
  });
  const core = useWorkspaceSessionDraftCore({
    target,
    runnerBlockedReason: choice.reason,
    draft,
    composer: draftState.draft,
    isHostConnected: gate.open,
    resolveModelReadiness: resolveNewChatModelReadiness,
  });

  const sessionMentions = useSessionMentions(core.sessionMentionScope, draftState.draft);
  const fontScale = useFontScale();
  const lastTypedAt = useRef<number | null>(null);
  const { commitDraft } = draftState;
  const typeDraft = useCallback(
    (next: AgentChatComposerDraft) => {
      lastTypedAt.current = Date.now();
      commitDraft(next);
    },
    [commitDraft],
  );
  const editor = useComposerDraftEditor({
    fontScale,
    draft: draftState.draft,
    commitDraft: typeDraft,
    sessionMentions,
  });

  const repoSettingsError = core.optionsModel.repoConfig.error
    ? errorMessage(core.optionsModel.repoConfig.error)
    : null;
  const model = useMemo(
    () =>
      toNewChatModel(core.model, core.defaultModelSelection, {
        pending: core.optionsModel.repoConfig.isPending,
        error: repoSettingsError,
      }),
    [
      core.defaultModelSelection,
      core.model,
      core.optionsModel.repoConfig.isPending,
      repoSettingsError,
    ],
  );

  const pullRequestSource = useMemo(
    () =>
      checkout
        ? { workspace: { workspaceId: checkout.workspaceId, targetRunnerId: checkout.runnerId } }
        : null,
    [checkout],
  );
  const isReadOnly = core.startup.showingTranscript && !core.startup.isStarting;
  const policyModel: ComposerPolicyModel = {
    selectedModelDescriptor: model.selectedModelEntry,
    runningTurnModel: null,
    isSessionWorking: false,
    foregroundTurnActive: false,
    isStarting: core.startup.isStarting,
    isInteractionEnabled: true,
    isReadOnly,
    canSend: !isReadOnly && core.validation.canSubmit,
    isWaitingInput: false,
    isResumingSession: false,
    speed: model.speed,
    // The draft validation and the launch handle a typed `/goal` of a new session.
    typedGoalIsCommand: false,
    supportsAttachments: !model.runtimeKind || core.promptInput.support.supportsAttachments,
    steerBlockedReason: null,
    supportsFileSearch: core.promptInput.support.supportsFileSearch,
    supportsSubagentReferences: core.promptInput.support.supportsSubagentReferences,
    sessionMentionScope: sessionMentions.scope,
    supportsSlashCommands: core.promptInput.slashCommands.supportsSlashCommands,
    supportsSkillReferences: core.promptInput.support.supportsSkillReferences,
    pullRequestSource,
    readOnlyReason: core.startup.readOnlyReason,
    externalSendBlockedReason: core.startup.showingTranscript
      ? null
      : core.validation.sendBlockedReason,
    waitingInputPlaceholder: null,
    messageQueue: null,
  };
  const policy = useComposerPolicy({
    model: policyModel,
    draft: draftState.draft,
    primaryMode: "default",
    settingsReady: true,
    steerShortcutLabel: null,
  });
  const fieldText = composerFieldText(policy, policyModel, useCompactHeight());

  const { submit: submitCore, switchWorkspace: switchWorkspaceCore, discardPolicy } = core.actions;
  const { setPreSaveError } = core;
  const { isStarting } = core.startup;
  const { draftRef, isFocused: isFieldFocused } = editor;
  const { workspaceId } = workspace;
  const { canSubmit } = core.validation;
  const { sendDisabled } = policy;

  const handleSend = useCallback(async () => {
    if (isStarting || !canSubmit || sendDisabled) return;
    const submittedDraft = draftRef.current;
    if (!draftHasMeaningfulContent(submittedDraft)) return;
    haptics.light();
    lastTypedAt.current = null;
    let saved: SavedUnboundState | null = null;
    try {
      await submitCore({
        submittedComposer: submittedDraft,
        onSavedRecord: (record, attemptId) => {
          saved = { record, attemptId, submittedComposer: submittedDraft };
        },
        onBoundRecord: async (record, attemptId) => {
          await whenTypingPauses(lastTypedAt);
          const boundRoute = startedDraftSessionRoute(workspaceId, record, attemptId);
          if (!boundRoute || isHandedOff() || !navigation.isFocused()) return;
          markHandedOff();
          const identity = workspaceSessionIdentity(record);
          if (identity && isFieldFocused())
            handOverComposerFocus(agentSessionIdentityKey(identity));
          onOpenSession();
          router.replace(boundRoute);
          // The user still chooses the options of the next message, so the session goes on with them.
          if (identity && isModelSheetOpen.current)
            router.push(
              routes.composerOptions({ workspaceId, ...toAgentSessionIdentity(identity) }),
              SINGLE_SHEET,
            );
        },
      });
      // The start stopped before its session could open, or the user looks at another screen.
      if (saved && !isHandedOff()) {
        markHandedOff();
        onSavedUnbound(saved);
      }
    } catch (cause) {
      const err = cause instanceof Error ? cause : new Error(String(cause));
      setPreSaveError(err);
      feedback.show("error", "Could not start session", { description: err.message });
    }
  }, [
    canSubmit,
    draftRef,
    feedback,
    isFieldFocused,
    isHandedOff,
    isStarting,
    markHandedOff,
    navigation,
    onOpenSession,
    onSavedUnbound,
    router,
    sendDisabled,
    setPreSaveError,
    submitCore,
    workspaceId,
  ]);

  const sendDraft = useCallback(() => {
    void handleSend();
  }, [handleSend]);

  const handleDiscard = useCallback(() => {
    blurFocusedField();
    discardDraft(draftId, discardPolicy, () => {
      markHandedOff();
      closeScreen(navigation);
    });
  }, [discardDraft, discardPolicy, draftId, markHandedOff, navigation]);

  const handleSwitchWorkspace = useCallback(
    (nextWorkspaceId: string) => {
      const result = switchWorkspaceCore(nextWorkspaceId);
      if (result.switched) {
        router.setParams({ workspaceId: nextWorkspaceId, draftId });
      }
    },
    [draftId, router, switchWorkspaceCore],
  );

  const openModelSheet = useCallback(() => {
    blurFocusedField();
    model.onCatalogSelectorOpen();
    setModelSheetOpen(true);
  }, [model]);

  const interactions = useComposerInteractions({
    pullRequestSource,
    draft: draftState.draft,
    editor,
    promptInput: core.promptInput,
    selectingModel: !model.selectedModelEntry,
    attachmentSupport: model.selectedModelEntry?.attachmentSupport,
    isInputDisabled: policy.isComposerInputDisabled,
    attachmentsEnabled: !policy.isComposerInputDisabled,
    sendDisabled: policy.sendDisabled,
    onSend: sendDraft,
    sessionMentions,
  });

  const modelDisplay = composerModelText({
    selectedModel: model.selection,
    modelName: model.selectedModelEntry?.modelName,
    catalog: model.catalog,
  });
  const hasContent = useMemo(() => draftHasMeaningfulContent(draftState.draft), [draftState.draft]);
  const cardState = composerCardState({
    isWaitingInput: false,
    inputDisabled: policy.isComposerInputDisabled,
  });

  return {
    runner,
    ui: {
      workspaces,
      preSaveError: core.preSaveError,
      hostValidationError: core.hostValidationError,
      modelSheetOpen,
      setModelSheetOpen,
    },
    startup: {
      attemptId: core.startup.attemptId,
      isAttemptPending: core.startup.isAttemptPending,
      isStarting: core.startup.isStarting,
      showingTranscript: core.startup.showingTranscript,
      isReadOnly,
      submittedComposer: core.startup.submittedComposer,
      isHandedOff,
    },
    optionsModel: core.optionsModel,
    model,
    composer: {
      draft: draftState.draft,
      editor,
      policy,
      fieldText,
      promptInput: core.promptInput,
      modelDisplay,
      canSend: hasContent && !policy.sendDisabled,
      cardState,
      ...interactions,
    },
    actions: {
      send: sendDraft,
      discard: handleDiscard,
      switchWorkspace: handleSwitchWorkspace,
      openModelSheet,
    },
  };
}

export type NewChatDraftController = ReturnType<typeof useNewChatDraftController>;
