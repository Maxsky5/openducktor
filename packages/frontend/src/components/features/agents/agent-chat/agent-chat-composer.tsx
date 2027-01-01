import { PendingFeedbackRow } from "@/features/feedback/pending-feedback-row";
import { SideChatContext } from "@openducktor/frontend-core/sessions/side-chats";
import { buildModelPickerSelectionPolicy } from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import {
  ShortcutScope,
  ShortcutButton,
  useShortcutTitle,
} from "@/features/shortcuts/shortcut-controls";

import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import { useCommandPalettePageCommands } from "@/features/command-palette/command-palette-context";
import {
  SessionViewContext,
  useOnSessionViewShow,
  useSessionViewActive,
  useSessionViewShownReader,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import {
  createTerminalChatBindingKey,
  useGuardedTerminalChatTarget,
} from "@openducktor/frontend-core/terminals/terminal-chat-target";
import {
  useComposerTerminalTargetConnectionId,
  usePublishComposerTerminalTarget,
} from "./agent-chat-terminal-target";
import { Paperclip, Square } from "lucide-react";
import {
  memo,
  type ReactElement,
  type Ref,
  type RefObject,
  use,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import type { AgentMessageSubmitMode } from "@openducktor/contracts";
import { toast } from "sonner";
import { modelEffortOptions } from "@openducktor/frontend-core/sessions/model-selection/model-selection-options";
import type { HandoffSelection } from "@openducktor/frontend-core/sessions/send/runtime-handoff";
import { ModelPicker } from "@/components/features/agents/model-picker";
import { BorderRay } from "@/components/ui/border-ray";
import { cn } from "@/lib/utils";
import type { AgentChatComposerModel } from "./agent-chat.types";
import { AgentChatAttachmentChip } from "./agent-chat-attachment-chip";
import { AgentChatGoalRow } from "./agent-chat-goal-row";
import { AgentChatBackgroundTaskBar } from "./agent-chat-background-task-bar";
import {
  buildComposerAttachmentsFromFiles,
  composerFileInputAccept,
} from "./agent-chat-attachment-intake";
import {
  createComposerAutofocusState,
  didFocusStayOnWaitAnchor,
  resolveComposerAutofocus,
} from "./agent-chat-composer-autofocus";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerFocusTarget,
  appendAttachmentsToDraft,
  caretInJoinedDraft,
  removeAttachmentFromDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  AgentChatComposerEditor,
  type AgentChatComposerEditorCatalog,
} from "./agent-chat-composer-editor";
import { AgentChatMessageQueue } from "./agent-chat-message-queue";
import {
  ACTIVE_COMPOSER_CARD_CLASS_NAME,
  COMPOSER_CARD_CLASS_NAME,
  COMPOSER_QUIET_CONTROL_CLASS_NAME,
} from "./agent-chat-composer-surface";
import {
  focusEditorEnd,
  readEditorCaret,
  setCaretOffsetWithinElement,
} from "./agent-chat-composer-selection";
import {
  AgentChatComposerPendingNotices,
  AgentChatComposerSendControl,
} from "./agent-chat-composer-pending-items";
import { AgentContextUsageIndicator } from "./agent-context-usage-indicator";
import { useAgentChatComposerDraftState } from "@openducktor/frontend-core/sessions/composer/use-agent-chat-composer-draft-state";
import { documentVisibility } from "@/features/session-navigation/document-visibility";
import { useAgentChatSettings } from "./agent-chat-settings-context";
import {
  hasComposerSendContent,
  useComposerPolicy,
} from "@openducktor/frontend-core/sessions/composer/agent-chat-composer-policy";
import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import { useAgentChatComposerSubmit } from "@openducktor/frontend-core/sessions/composer/use-agent-chat-composer-submit";
import type { ComposerFailure } from "@openducktor/frontend-core/sessions/composer/composer-failure";
import { steerShortcutLabel } from "@/lib/steer-shortcut";
import { useStableCallback } from "@/lib/use-stable-callback";
import { RuntimeHandoffCue } from "./agent-chat-runtime-handoff";
import type { AgentChatComposerPromptRecall } from "./agent-chat-prompt-recall";
import { useAgentChatComposerPromptRecall } from "./use-agent-chat-prompt-recall";
import { useSteerQueuedMessages } from "./use-steer-queued-messages";

const MemoizedAgentChatComposerEditor = memo(AgentChatComposerEditor);

export type AgentChatComposerHandle = {
  addFiles: (files: File[]) => void;
};

const resolveModelPickerReadOnlyReason = ({
  isReadOnly,
  readOnlyReason,
  isPreparing,
  isInteractionEnabled,
  isRuntimeLocked,
}: {
  isReadOnly: boolean;
  readOnlyReason: string | null | undefined;
  isPreparing: boolean;
  isInteractionEnabled: boolean;
  isRuntimeLocked: boolean;
}): string | null => {
  if (isReadOnly) {
    return readOnlyReason ?? "Model selection is unavailable right now.";
  }
  if (isPreparing) {
    return "Wait for the session to start.";
  }
  if (!isInteractionEnabled && isRuntimeLocked) {
    return "Model selection is unavailable right now.";
  }
  return null;
};

export function AgentChatComposer({
  model,
  autoFocus = true,
  ref,
}: {
  model: AgentChatComposerModel;
  autoFocus?: boolean;
  ref?: Ref<AgentChatComposerHandle>;
}): ReactElement {
  const chatSettings = useAgentChatSettings();
  const settingsReady = chatSettings !== null;
  const primaryMode: AgentMessageSubmitMode = chatSettings?.steerMessagesByDefault
    ? "steer"
    : "default";
  const {
    displayedSessionKey,
    isInteractionEnabled,
    isReadOnly,
    draftScope,
    composerEditorRef,
    onComposerEditorInput,
  } = model;

  const {
    draft,
    commitDraft,
    setDisplayedDraft,
    createSubmittedDraftSnapshot,
    clearSubmittedDraft,
    restoreSubmittedDraft,
  } = useAgentChatComposerDraftState({
    scope: draftScope,
    visibility: documentVisibility,
  });
  const draftRef = useRef<AgentChatComposerDraft>(draft);
  const selectionMemoryRef = useRef<AgentChatComposerFocusTarget | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  const handoffSelection = model.handoff?.selection;
  const policy = useComposerPolicy({
    model,
    handoffSelection,
    draft,
    primaryMode,
    settingsReady,
    steerShortcutLabel: steerShortcutLabel(),
  });
  const {
    isComposerInputDisabled,
    placeholder,
    attachmentErrors,
    hasSlashAttachmentConflict,
    sendInputBlocked,
    defaultSendDisabled,
    sendDisabled,
    sendBlockedReason,
    pendingSendBlockedReason,
    prediction,
  } = policy;
  const attachmentAccept = composerFileInputAccept(policy, handoffSelection !== undefined);
  // A send clears the draft at once, so the user can write the next message while it runs.
  const attachmentIntakeDisabled = !attachmentAccept || isComposerInputDisabled;

  const handleDraftChange = useCallback(
    (nextDraft: AgentChatComposerDraft) => {
      draftRef.current = nextDraft;
      commitDraft(nextDraft);
    },
    [commitDraft],
  );

  const handleRemoveAttachment = useCallback(
    (attachmentId: string): void => {
      handleDraftChange(removeAttachmentFromDraft(draftRef.current, attachmentId));
      onComposerEditorInput();
    },
    [handleDraftChange, onComposerEditorInput],
  );

  const handleAddFiles = useCallback(
    (files: File[]): void => {
      if (attachmentIntakeDisabled) {
        return;
      }

      const attachments = buildComposerAttachmentsFromFiles(files);
      if (attachments.length === 0) {
        return;
      }
      handleDraftChange(appendAttachmentsToDraft(draftRef.current, attachments));
      onComposerEditorInput();
    },
    [attachmentIntakeDisabled, handleDraftChange, onComposerEditorInput],
  );

  useImperativeHandle(
    ref,
    () => ({
      addFiles: handleAddFiles,
    }),
    [handleAddFiles],
  );

  const openAttachmentPicker = useCallback((): void => {
    if (attachmentIntakeDisabled) {
      return;
    }
    attachmentInputRef.current?.click();
  }, [attachmentIntakeDisabled]);

  useLayoutEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  const terminalTargetConnectionId = useComposerTerminalTargetConnectionId();
  const sessionView = use(SessionViewContext);
  const scheduleComposerFocus = useAgentChatComposerFocus({
    composerEditorRef,
    displayedSessionKey: autoFocus ? displayedSessionKey : null,
    isComposerInputDisabled,
  });

  const terminalDraftWriter = useMemo(() => {
    const persistence = draftScope.persistence;
    const updateExternal = persistence?.updateExternal;
    if (!persistence || !updateExternal) return null;
    return { targetKey: persistence.targetKey, updateDraft: updateExternal };
  }, [draftScope.persistence]);

  const terminalBindingKey =
    terminalTargetConnectionId !== null && terminalDraftWriter !== null
      ? createTerminalChatBindingKey([
          String(terminalTargetConnectionId),
          sessionView?.id ?? "standalone",
          terminalDraftWriter.targetKey,
        ])
      : null;

  const getTerminalExcerptInsertionTarget = useCallback(() => selectionMemoryRef.current, []);

  const handleTerminalExcerptAppended = useCallback(
    (focusTarget: AgentChatComposerFocusTarget | null): void => {
      if (focusTarget) {
        selectionMemoryRef.current = focusTarget;
      }
      scheduleComposerFocus(() => focusTarget);
    },
    [scheduleComposerFocus],
  );

  const terminalChatTarget = useGuardedTerminalChatTarget({
    bindingKey: terminalBindingKey,
    draftWriter: terminalDraftWriter,
    enabled: !isComposerInputDisabled,
    getInsertionTarget: getTerminalExcerptInsertionTarget,
    onAppended: handleTerminalExcerptAppended,
  });
  usePublishComposerTerminalTarget(terminalChatTarget);

  const hardModelPickerReadOnlyReason = model.handoff?.blocked
    ? "Resolve the pending handoff before changing the model."
    : resolveModelPickerReadOnlyReason({
        isReadOnly,
        readOnlyReason: model.readOnlyReason,
        isPreparing: model.isStarting && !model.startsFirstMessage,
        isInteractionEnabled,
        isRuntimeLocked: model.modelPicker.selectionPolicy.kind === "runtime_locked",
      });

  const reportSendError = useCallback((failure: ComposerFailure): void => {
    toast.error(failure.title, { description: failure.message });
  }, []);
  const promptRecall = useAgentChatComposerPromptRecall({
    sessionKey: displayedSessionKey,
    draft,
    readConversationMessages: model.readConversationMessages,
  });
  const { focusAtSendRef, handleDraftReplaced } = useDraftReplacementFocus({
    composerEditorRef,
    draftRef,
    persistence: draftScope.persistence,
    scheduleComposerFocus,
    onComposerEditorInput,
  });
  const submitDraft = useAgentChatComposerSubmit({
    model,
    draftState: {
      createSubmittedDraftSnapshot,
      clearSubmittedDraft,
      restoreSubmittedDraft,
      setDisplayedDraft,
    },
    draftRef,
    settingsReady,
    sendInputBlocked,
    defaultSendDisabled,
    reportError: reportSendError,
    onDraftReplaced: handleDraftReplaced,
  });
  const handleSubmit = useCallback(
    (mode: AgentMessageSubmitMode): Promise<void> => {
      focusAtSendRef.current = document.activeElement;
      return submitDraft(mode);
    },
    [focusAtSendRef, submitDraft],
  );
  const steerQueuedMessages = useSteerQueuedMessages();
  // A steer from the keyboard without content steers the queued messages instead.
  const handleEditorSend = useStableCallback(
    async (mode: AgentMessageSubmitMode): Promise<void> => {
      if (mode === "steer" && !hasComposerSendContent(draftRef.current, model.pendingSendItems)) {
        // Until settings load, the composer cannot tell which key steers.
        if (settingsReady) steerQueuedMessages(model);
        return;
      }
      await handleSubmit(mode);
    },
  );
  const submitComposerAction = useCallback((): void => {
    void handleSubmit(primaryMode);
  }, [handleSubmit, primaryMode]);
  const shortcutActive = useSessionViewActive();
  const isViewShown = useSessionViewShownReader();
  useCommandPalettePageCommands(
    shortcutActive
      ? [
          {
            id: "session-send" as const,
            isVisible: isViewShown,
            keywords: ["submit", "send"],
            target: { kind: "session", key: model.displayedSessionKey ?? "draft" },
            disabledReason: () =>
              sendDisabled ? (sendBlockedReason ?? "Sending is unavailable.") : null,
            run: submitComposerAction,
          },
          {
            id: "session-stop" as const,
            isVisible: isViewShown,
            keywords: ["stop", "interrupt"],
            target: { kind: "session", key: model.displayedSessionKey ?? "draft" },
            disabledReason: () => (model.canStopSession ? null : "No run can be stopped."),
            run: model.onStopSession,
          },
          {
            id: "session-attach" as const,
            isVisible: isViewShown,
            keywords: ["files", "attachment"],
            target: { kind: "session", key: model.displayedSessionKey ?? "draft" },
            disabledReason: () =>
              attachmentIntakeDisabled ? "Attachments are unavailable." : null,
            run: openAttachmentPicker,
          },
        ]
      : [],
  );
  return (
    <AgentChatComposerFormView
      primaryMode={primaryMode}
      sendBlockedReason={sendBlockedReason}
      model={model}
      draft={draft}
      selectionMemoryRef={selectionMemoryRef}
      attachmentInputRef={attachmentInputRef}
      attachmentAccept={attachmentAccept}
      attachmentErrors={attachmentErrors}
      attachmentIntakeDisabled={attachmentIntakeDisabled}
      composerPlaceholder={placeholder}
      hasSlashAttachmentConflict={hasSlashAttachmentConflict}
      isComposerInputDisabled={isComposerInputDisabled}
      pendingSendBlockedReason={pendingSendBlockedReason}
      hardModelPickerReadOnlyReason={hardModelPickerReadOnlyReason}
      sendDisabled={sendDisabled}
      onAddFiles={handleAddFiles}
      onDraftChange={handleDraftChange}
      onPickAttachments={openAttachmentPicker}
      onRemoveAttachment={handleRemoveAttachment}
      onSend={handleEditorSend}
      promptRecall={promptRecall}
      prediction={prediction}
      submitAction={submitComposerAction}
    />
  );
}

type AgentChatComposerFormViewProps = {
  primaryMode: AgentMessageSubmitMode;
  sendBlockedReason: string | null;
  model: AgentChatComposerModel;
  draft: AgentChatComposerDraft;
  selectionMemoryRef: RefObject<AgentChatComposerFocusTarget | null>;
  attachmentInputRef: RefObject<HTMLInputElement | null>;
  attachmentAccept: string;
  attachmentErrors: Record<string, string>;
  attachmentIntakeDisabled: boolean;
  composerPlaceholder: string;
  hasSlashAttachmentConflict: boolean;
  isComposerInputDisabled: boolean;
  pendingSendBlockedReason: string | null;
  hardModelPickerReadOnlyReason: string | null;
  sendDisabled: boolean;
  onAddFiles: (files: File[]) => void;
  onDraftChange: (draft: AgentChatComposerDraft) => void;
  onPickAttachments: () => void;
  onRemoveAttachment: (attachmentId: string) => void;
  onSend: (mode: AgentMessageSubmitMode) => Promise<void>;
  promptRecall: AgentChatComposerPromptRecall | undefined;
  prediction: ComposerPredictionModel | null;
  submitAction: () => void;
};

// The selectors shrink and truncate their labels in a narrow pane. They have no border, so focus
// shows as a ring.
const COMPOSER_SELECTOR_TRIGGER_CLASS_NAME = cn(
  COMPOSER_QUIET_CONTROL_CLASS_NAME,
  "!h-7 !w-auto shrink !rounded-lg !border-transparent !bg-transparent text-xs hover:!bg-muted focus-visible:ring-2 data-[state=open]:!bg-muted",
);

const AgentChatComposerControls = memo(function AgentChatComposerControls({
  speed,
  handoffSelection,
  onPickAttachments,
  attachmentIntakeDisabled,
  selectedModelSelection,
  agentOptions,
  modelPicker,
  variantOptions,
  hardModelPickerReadOnlyReason,
  onSelectAgent,
  onSelectVariant,
  contextUsage,
  canStopSession,
  onStopSession,
  sendDisabled,
  startsFirstMessage,
}: {
  speed: AgentChatComposerModel["speed"];
  handoffSelection: HandoffSelection | undefined;
  onPickAttachments: () => void;
  attachmentIntakeDisabled: boolean;
  selectedModelSelection: AgentChatComposerModel["selectedModelSelection"];
  agentOptions: AgentChatComposerModel["agentOptions"];
  modelPicker: AgentChatComposerModel["modelPicker"];
  variantOptions: AgentChatComposerModel["variantOptions"];
  hardModelPickerReadOnlyReason: string | null;
  onSelectAgent: AgentChatComposerModel["onSelectAgent"];
  onSelectVariant: AgentChatComposerModel["onSelectVariant"];
  contextUsage: AgentChatComposerModel["contextUsage"];
  canStopSession: boolean;
  onStopSession: AgentChatComposerModel["onStopSession"];
  sendDisabled: boolean;
  startsFirstMessage: boolean;
}): ReactElement {
  const modelTrigger = useRef<HTMLButtonElement>(null);
  const delegated = use(SideChatContext)?.kind === "delegated";
  const shortcutOwner = useLocalShortcuts(
    modelTrigger,
    [
      {
        id: "session-model" as const,
        run: () => modelTrigger.current?.click(),
        disabledReason: hardModelPickerReadOnlyReason,
      },
    ],
    "form",
  );

  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <div className="flex flex-wrap items-end gap-2 px-2 pb-2 pt-1">
        <div className="flex min-w-0 flex-auto flex-wrap items-center gap-1">
          <ShortcutButton
            shortcutId="session-attach"
            type="button"
            size="icon"
            variant="ghost"
            className={cn("size-7 rounded-lg hover:bg-muted", COMPOSER_QUIET_CONTROL_CLASS_NAME)}
            aria-label="Add attachment"
            disabled={attachmentIntakeDisabled}
            onClick={onPickAttachments}
          >
            <Paperclip className="size-3.5" />
          </ShortcutButton>

          <ModelPicker
            triggerVariant="composer"
            shortcutId="session-model"
            triggerRef={modelTrigger}
            popoverSide="top"
            popoverAvoidCollisions={false}
            runnerId={modelPicker.runnerId}
            runtimes={modelPicker.runtimes}
            value={modelPicker.value}
            favoriteState={modelPicker.favoriteState}
            selectionPolicy={
              hardModelPickerReadOnlyReason
                ? { kind: "read_only", reason: hardModelPickerReadOnlyReason }
                : startsFirstMessage
                  ? buildModelPickerSelectionPolicy(
                      modelPicker.value?.runtimeKind,
                      modelPicker.value?.runtimeProfileId,
                    )
                  : modelPicker.selectionPolicy
            }
            options={
              handoffSelection
                ? {
                    effort: {
                      options: modelEffortOptions(handoffSelection.descriptor),
                      value: handoffSelection.model.variant,
                      onSelect: (variant) =>
                        modelPicker.onValueChange({ ...handoffSelection.model, variant }),
                    },
                  }
                : {
                    effort: {
                      options: variantOptions,
                      value: selectedModelSelection?.variant,
                      onSelect: onSelectVariant,
                    },
                    profile: delegated
                      ? undefined
                      : {
                          options: agentOptions,
                          value: selectedModelSelection?.profileId,
                          onSelect: onSelectAgent,
                        },
                    speed: {
                      control: speed
                        ? {
                            ...speed,
                            disabled: speed.disabled || hardModelPickerReadOnlyReason !== null,
                          }
                        : null,
                    },
                  }
            }
            placeholder="Model"
            triggerClassName={cn(
              COMPOSER_SELECTOR_TRIGGER_CLASS_NAME,
              "max-w-[min(26rem,100%)] !px-2",
            )}
            onValueChange={modelPicker.onValueChange}
            onOpenChange={modelPicker.onOpenChange}
          />
        </div>

        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-x-3 gap-y-1">
          {contextUsage ? (
            <AgentContextUsageIndicator
              totalTokens={contextUsage.totalTokens}
              contextWindow={contextUsage.contextWindow}
              {...(contextUsage.outputLimit !== undefined
                ? { outputLimit: contextUsage.outputLimit }
                : {})}
            />
          ) : null}
          <div className="flex shrink-0 items-center gap-1.5">
            {canStopSession ? (
              <ShortcutButton
                shortcutId="session-stop"
                type="button"
                size="icon"
                variant="destructive"
                className="size-8 rounded-lg"
                aria-label="Stop session"
                onClick={onStopSession}
              >
                <Square className="size-3 fill-current" />
              </ShortcutButton>
            ) : null}
            <AgentChatComposerSendControl sendDisabled={sendDisabled} />
          </div>
        </div>
      </div>
    </ShortcutScope>
  );
});

function AgentChatComposerAttachments({
  draft,
  attachmentErrors,
  hasSlashAttachmentConflict,
  onRemoveAttachment,
}: Pick<
  AgentChatComposerFormViewProps,
  "draft" | "attachmentErrors" | "hasSlashAttachmentConflict" | "onRemoveAttachment"
>): ReactElement | null {
  const attachments = draft.attachments ?? [];
  if (attachments.length === 0) return null;
  return (
    <section className="px-3 pt-3">
      <div className="flex flex-wrap gap-2">
        {attachments.map((attachment) => (
          <AgentChatAttachmentChip
            key={attachment.id}
            attachment={attachment}
            error={attachmentErrors[attachment.id] ?? null}
            onRemove={() => onRemoveAttachment(attachment.id)}
          />
        ))}
      </div>
      {hasSlashAttachmentConflict ? (
        <p className="mt-2 text-xs text-destructive">
          Remove attachments before running a slash command.
        </p>
      ) : null}
    </section>
  );
}

const composerCardClassName = ({
  isWaitingInput,
  isInputMuted,
}: {
  isWaitingInput: boolean;
  isInputMuted: boolean;
}): string => {
  if (isWaitingInput) {
    return cn(COMPOSER_CARD_CLASS_NAME, "odt-waiting-input-card bg-chat-surface");
  }
  if (isInputMuted) {
    return cn(COMPOSER_CARD_CLASS_NAME, "bg-chat-surface/60");
  }
  return ACTIVE_COMPOSER_CARD_CLASS_NAME;
};

function AgentChatComposerFormView({
  primaryMode,
  sendBlockedReason,
  model,
  draft,
  selectionMemoryRef,
  attachmentInputRef,
  attachmentAccept,
  attachmentErrors,
  attachmentIntakeDisabled,
  composerPlaceholder,
  hasSlashAttachmentConflict,
  isComposerInputDisabled,
  pendingSendBlockedReason,
  hardModelPickerReadOnlyReason,
  sendDisabled,
  onAddFiles,
  onDraftChange,
  onPickAttachments,
  onRemoveAttachment,
  onSend,
  promptRecall,
  prediction,
  submitAction,
}: AgentChatComposerFormViewProps): ReactElement {
  const {
    pendingSendItems,
    isSessionWorking,
    isWaitingInput,
    selectedModelSelection,
    supportsSlashCommands,
    supportsFileSearch,
    supportsSkillReferences,
    supportsSubagentReferences,
    slashCommands,
    slashCommandsError,
    isSlashCommandsLoading,
    isMcpPromptsLoading,
    skills,
    skillsError,
    isSkillsLoading,
    subagents,
    subagentsError,
    isSubagentsLoading,
    retrySlashCommands,
    retrySkills,
    retrySubagents,
    onCatalogMenuOpen,
    searchFiles,
    pullRequestSource,
    sessionMentionScope,
    agentOptions,
    modelPicker,
    variantOptions,
    onSelectAgent,
    onSelectVariant,
    contextUsage,
    canStopSession,
    onStopSession,
    composerFormRef,
    composerEditorRef,
    onComposerEditorInput,
  } = model;
  const focusComposerTitle = useShortcutTitle(
    "focus-composer",
    "Focus composer",
    !isComposerInputDisabled,
  );
  // One object while the catalogs stay the same, so other model changes skip the editor.
  const editorCatalog = useMemo<AgentChatComposerEditorCatalog>(
    () => ({
      supportsSlashCommands,
      supportsFileSearch,
      supportsSkillReferences,
      supportsSubagentReferences,
      slashCommands,
      slashCommandsError,
      isSlashCommandsLoading,
      isMcpPromptsLoading,
      skills,
      skillsError,
      isSkillsLoading,
      subagents,
      subagentsError,
      isSubagentsLoading,
      retrySlashCommands,
      retrySkills,
      retrySubagents,
      onCatalogMenuOpen,
      searchFiles,
      pullRequestSource,
      sessionMentionScope,
    }),
    [
      supportsSlashCommands,
      supportsFileSearch,
      supportsSkillReferences,
      supportsSubagentReferences,
      slashCommands,
      slashCommandsError,
      isSlashCommandsLoading,
      isMcpPromptsLoading,
      skills,
      skillsError,
      isSkillsLoading,
      subagents,
      subagentsError,
      isSubagentsLoading,
      retrySlashCommands,
      retrySkills,
      retrySubagents,
      onCatalogMenuOpen,
      searchFiles,
      pullRequestSource,
      sessionMentionScope,
    ],
  );

  return (
    <form
      ref={composerFormRef}
      className="px-4 pb-4"
      // A form action runs in a transition, so the sent message would show later than with Enter.
      onSubmit={(event) => {
        event.preventDefault();
        submitAction();
      }}
    >
      <input
        ref={attachmentInputRef}
        type="file"
        aria-label="Add attachments"
        multiple
        accept={attachmentAccept}
        disabled={attachmentIntakeDisabled}
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length > 0) {
            onAddFiles(files);
          }
          event.currentTarget.value = "";
        }}
      />
      {/* Queue controls stay available while the runtime cannot receive messages. */}
      {model.messageQueue ? (
        <AgentChatMessageQueue model={model.messageQueue} composer={model} />
      ) : null}
      <AgentChatBackgroundTaskBar
        model={model.isReadOnly ? null : model.backgroundTasks}
        scope={model.displayedSessionKey}
      />
      <AgentChatGoalRow
        model={model.isReadOnly ? null : model.goalRow}
        scope={model.goalRowScope}
      />
      <RuntimeHandoffCue
        runnerId={modelPicker.runnerId}
        notice={model.handoff?.notice}
        sourceModel={model.selectedModelDescriptor?.modelName}
        currentRuntime={model.handoff?.identity?.runtimeKind}
        editorRef={composerEditorRef}
      />
      <div
        className={composerCardClassName({
          isWaitingInput,
          isInputMuted: isComposerInputDisabled,
        })}
      >
        {isSessionWorking && !isWaitingInput ? (
          <BorderRay
            strokeWidth={2.6}
            rayLengthRatio={0.12}
            {...(model.accentColor ? { color: model.accentColor } : {})}
          />
        ) : null}
        <div className="relative z-10">
          <PendingFeedbackRow
            citationOwnerKey={model.citationOwnerKey}
            commentOwnerKey={model.commentOwnerKey}
          />
          <AgentChatComposerPendingNotices
            pendingSendItems={pendingSendItems}
            pendingSendBlockedReason={pendingSendBlockedReason}
          />
          <AgentChatComposerAttachments
            draft={draft}
            attachmentErrors={attachmentErrors}
            hasSlashAttachmentConflict={hasSlashAttachmentConflict}
            onRemoveAttachment={onRemoveAttachment}
          />
          <MemoizedAgentChatComposerEditor
            title={focusComposerTitle}
            draft={draft}
            onDraftChange={onDraftChange}
            onAddFiles={onAddFiles}
            placeholder={composerPlaceholder}
            disabled={isComposerInputDisabled}
            editorRef={composerEditorRef}
            selectionMemoryRef={selectionMemoryRef}
            onEditorInput={onComposerEditorInput}
            onSend={onSend}
            primaryMode={primaryMode}
            catalog={editorCatalog}
            promptRecall={promptRecall}
            prediction={prediction}
            sessionKey={model.displayedSessionKey}
          />

          <SendNotice reason={sendBlockedReason} />
          <AgentChatComposerControls
            speed={model.speed}
            handoffSelection={model.handoff?.selection}
            onPickAttachments={onPickAttachments}
            attachmentIntakeDisabled={attachmentIntakeDisabled}
            selectedModelSelection={selectedModelSelection}
            agentOptions={agentOptions}
            modelPicker={modelPicker}
            variantOptions={variantOptions}
            hardModelPickerReadOnlyReason={hardModelPickerReadOnlyReason}
            onSelectAgent={onSelectAgent}
            onSelectVariant={onSelectVariant}
            contextUsage={contextUsage}
            canStopSession={canStopSession}
            onStopSession={onStopSession}
            sendDisabled={sendDisabled}
            startsFirstMessage={model.startsFirstMessage === true}
          />
        </div>
      </div>
    </form>
  );
}

function SendNotice({ reason }: { reason: string | null }): ReactElement | null {
  if (!reason) return null;
  return (
    <p role="status" className="px-3 pb-2 text-xs text-muted-foreground">
      {reason}
    </p>
  );
}

/** Keeps the focus and the caret of the user when a send changes the draft that the editor shows. */
function useDraftReplacementFocus({
  composerEditorRef,
  draftRef,
  persistence,
  scheduleComposerFocus,
  onComposerEditorInput,
}: Pick<AgentChatComposerModel, "composerEditorRef" | "onComposerEditorInput"> & {
  draftRef: RefObject<AgentChatComposerDraft>;
  persistence: AgentChatComposerModel["draftScope"]["persistence"];
  scheduleComposerFocus: ReturnType<typeof useAgentChatComposerFocus>;
}) {
  const focusAtSendRef = useRef<Element | null>(null);
  /** A message that comes back goes before the text of the user, so the caret moves with the text. */
  const focusSameText = useCallback((): void => {
    const written = draftRef.current;
    const caret = composerEditorRef.current && readEditorCaret(composerEditorRef.current);
    scheduleComposerFocus(() => caret && caretInJoinedDraft(written, draftRef.current, caret));
  }, [composerEditorRef, draftRef, scheduleComposerFocus]);
  /** A send ends later, so the focus and the caret stay where the user moved them since. */
  const handleDraftReplaced = useCallback((): void => {
    onComposerEditorInput();
    const activeElement = document.activeElement;
    if (
      didFocusStayOnWaitAnchor(focusAtSendRef.current, activeElement) ||
      composerEditorRef.current?.contains(activeElement)
    )
      focusSameText();
  }, [composerEditorRef, focusSameText, onComposerEditorInput]);
  // An earlier view of this chat can put its unsent message in the draft that this composer shows.
  const subscribeExternalChange = persistence.subscribeExternalChange;
  useLayoutEffect(
    () =>
      subscribeExternalChange?.(() => {
        if (composerEditorRef.current?.contains(document.activeElement)) focusSameText();
      }),
    [composerEditorRef, focusSameText, subscribeExternalChange],
  );
  return { focusAtSendRef, handleDraftReplaced };
}

const INITIAL_AUTOFOCUS_STATE = createComposerAutofocusState();

function useAgentChatComposerFocus({
  composerEditorRef,
  displayedSessionKey,
  isComposerInputDisabled,
}: {
  composerEditorRef: AgentChatComposerModel["composerEditorRef"];
  displayedSessionKey: string | null;
  isComposerInputDisabled: boolean;
}): (readTarget?: () => AgentChatComposerFocusTarget | null) => void {
  const composerAutofocusStateRef = useRef(INITIAL_AUTOFOCUS_STATE);
  const isViewShown = useSessionViewShownReader();

  const focusComposerEditor = useCallback(
    (focusTarget?: AgentChatComposerFocusTarget | null): boolean => {
      const editor = composerEditorRef.current;
      if (!editor?.isConnected || !isViewShown()) return false;
      if (focusTarget) {
        const segment = editor.querySelector<HTMLElement>(
          `[data-text-segment-id="${CSS.escape(focusTarget.segmentId)}"]`,
        );
        if (segment) {
          setCaretOffsetWithinElement(segment, focusTarget.offset);
          return editor.contains(editor.ownerDocument.activeElement);
        }
      }
      focusEditorEnd(editor);
      return editor.contains(editor.ownerDocument.activeElement);
    },
    [composerEditorRef, isViewShown],
  );

  // The target is read in the frame, after the render that changes the draft.
  const scheduleComposerFocus = useCallback(
    (readTarget?: () => AgentChatComposerFocusTarget | null) => {
      requestAnimationFrame(() => focusComposerEditor(readTarget?.()));
    },
    [focusComposerEditor],
  );

  const runAutofocus = useCallback((): void => {
    const composerAutofocusState = composerAutofocusStateRef.current;
    if (!isViewShown()) {
      if (
        displayedSessionKey &&
        composerAutofocusState.lastDisplayedSessionKey !== displayedSessionKey
      ) {
        composerAutofocusStateRef.current = {
          lastDisplayedSessionKey: displayedSessionKey,
          pendingAutofocusSessionKey: displayedSessionKey,
          waitAnchor: null,
        };
      }
      return;
    }

    const activeElement = document.activeElement;
    const autofocusResult = resolveComposerAutofocus(composerAutofocusState, {
      displayedSessionKey,
      isComposerInteractive: !isComposerInputDisabled,
      activeElement,
      focusInsideComposer: composerEditorRef.current?.contains(activeElement) ?? false,
    });
    composerAutofocusStateRef.current =
      autofocusResult.shouldFocus && !focusComposerEditor()
        ? {
            ...autofocusResult.nextState,
            pendingAutofocusSessionKey: displayedSessionKey,
            waitAnchor: activeElement,
          }
        : autofocusResult.nextState;
  }, [
    displayedSessionKey,
    focusComposerEditor,
    isComposerInputDisabled,
    composerEditorRef,
    isViewShown,
  ]);

  useLayoutEffect(() => {
    runAutofocus();
  }, [runAutofocus]);

  useOnSessionViewShow(() => {
    if (composerAutofocusStateRef.current.pendingAutofocusSessionKey) {
      runAutofocus();
    }
  });

  return scheduleComposerFocus;
}
