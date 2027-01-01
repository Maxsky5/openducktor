import { PendingFeedbackRow } from "@/features/feedback/pending-feedback-row";
import { isChildChat, SideChatContext } from "@openducktor/frontend-core/sessions/side-chats";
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
import { MessageSquare, Paperclip, Square } from "lucide-react";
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
import { modelEffortOptions } from "@openducktor/frontend-core/sessions/model-selection/model-selection-options";
import type { HandoffSelection } from "@openducktor/frontend-core/sessions/send/runtime-handoff";
import { ModelPicker } from "@/components/features/agents/model-picker";
import { BorderRay } from "@/components/ui/border-ray";
import { cn } from "@/lib/utils";
import type { AgentChatComposerModel, ComposerModelControls } from "./agent-chat.types";
import { AgentChatAttachmentChip } from "./agent-chat-attachment-chip";
import { AgentChatGoalRow } from "./agent-chat-goal-row";
import { AgentChatBackgroundTaskBar } from "./agent-chat-background-task-bar";
import { composerFileInputAccept } from "./agent-chat-attachment-intake";
import {
  createComposerAutofocusState,
  resolveComposerAutofocus,
} from "./agent-chat-composer-autofocus";
import { type AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { ComposerEditor, type ComposerEditorHandle } from "./composer-editor/composer-editor";
import { type ComposerState, composerStateOf } from "./composer-state";
import { type ComposerAttachments, useComposerAttachments } from "./use-composer-attachments";
import { useComposerSend } from "./use-composer-send";
import { AgentChatMessageQueue } from "./agent-chat-message-queue";
import {
  ACTIVE_COMPOSER_CARD_CLASS_NAME,
  COMPOSER_CARD_CLASS_NAME,
  COMPOSER_QUIET_CONTROL_CLASS_NAME,
} from "./agent-chat-composer-surface";
import {
  AgentChatComposerPendingNotices,
  AgentChatComposerSendControl,
} from "./agent-chat-composer-pending-items";
import { AgentContextUsageIndicator } from "./agent-context-usage-indicator";
import { useAgentChatComposerDraftState } from "@openducktor/frontend-core/sessions/composer/use-agent-chat-composer-draft-state";
import { documentVisibility } from "@/features/session-navigation/document-visibility";
import { useAgentChatSettings } from "./agent-chat-settings-context";
import { useComposerPolicy } from "@openducktor/frontend-core/sessions/composer/agent-chat-composer-policy";
import type { TerminalExcerpt } from "@openducktor/frontend-core/terminals/terminal-excerpt";
import { moveAnimation } from "@/lib/move-animation";
import { steerShortcutLabel } from "@/lib/steer-shortcut";
import { RuntimeHandoffCue } from "./agent-chat-runtime-handoff";
import { useAgentChatComposerPromptRecall } from "./use-agent-chat-prompt-recall";

const MemoizedComposerEditor = memo(ComposerEditor);

export type AgentChatComposerHandle = {
  addFiles: (files: File[]) => void;
  focus: () => void;
  /** Continues a motion of another composer that this one replaces. */
  continueMotion: (animation: Animation) => void;
};

const resolveModelPickerReadOnlyReason = ({
  activity,
  delivery,
  modelControls,
}: AgentChatComposerModel): string | null => {
  if (delivery.handoff?.blocked) return "Resolve the pending handoff before changing the model.";
  if (activity.isReadOnly)
    return activity.readOnlyReason ?? "Model selection is unavailable right now.";
  if (activity.isStarting && !activity.startsFirstMessage) return "Wait for the session to start.";
  const isRuntimeLocked = modelControls.modelPicker.selectionPolicy.kind === "runtime_locked";
  return !activity.isInteractionEnabled && isRuntimeLocked
    ? "Model selection is unavailable right now."
    : null;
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
  const { activity, conversation, delivery, displayedSessionKey, draftScope, modelControls } =
    model;
  const composerState = useMemo(() => composerStateOf(model), [model]);

  const draftState = useAgentChatComposerDraftState({
    scope: draftScope,
    visibility: documentVisibility,
  });
  const { draft, draftKey, commitDraft } = draftState;
  const draftRef = useRef<AgentChatComposerDraft>(draft);
  const editorRef = useRef<ComposerEditorHandle | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const handoffSelection = delivery.handoff?.selection;
  const policy = useComposerPolicy({
    model: composerState,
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
    sendDisabled,
    sendBlockedReason,
    pendingSendBlockedReason,
    prediction,
  } = policy;
  const handleDraftChange = useCallback(
    (nextDraft: AgentChatComposerDraft) => {
      draftRef.current = nextDraft;
      commitDraft(nextDraft);
    },
    [commitDraft],
  );

  const attachmentAccept = composerFileInputAccept(policy, handoffSelection !== undefined);
  const attachments = useComposerAttachments({
    accept: attachmentAccept,
    isInputDisabled: isComposerInputDisabled,
    draftRef,
    onDraftChange: handleDraftChange,
  });
  const { addFiles } = attachments;

  useImperativeHandle(
    ref,
    () => ({
      addFiles,
      focus: () => void editorRef.current?.focus(),
      continueMotion: (animation) => {
        if (formRef.current) moveAnimation(animation, formRef.current);
      },
    }),
    [addFiles],
  );

  useLayoutEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  const scheduleComposerFocus = useAgentChatComposerFocus({
    editorRef,
    displayedSessionKey: autoFocus ? displayedSessionKey : null,
    isComposerInputDisabled,
  });

  useTerminalTarget({
    targetKey: draftScope.persistence.targetKey,
    editorRef,
    enabled: !isComposerInputDisabled,
    onAppended: scheduleComposerFocus,
  });

  const hardModelPickerReadOnlyReason = resolveModelPickerReadOnlyReason(model);
  const promptRecall = useAgentChatComposerPromptRecall({
    sessionKey: displayedSessionKey,
    draft,
    readConversationMessages: conversation?.readMessages,
  });
  const { submit, submitFromEditor } = useComposerSend({
    model,
    composerState,
    draftState,
    draftRef,
    primaryMode,
    settingsReady,
    policy,
    focusEditor: scheduleComposerFocus,
  });
  useComposerCommands({
    model,
    formRef,
    editorRef,
    sendBlockedReason: sendDisabled ? (sendBlockedReason ?? "Sending is unavailable.") : null,
    submit,
    attachments,
  });
  const focusComposerTitle = useShortcutTitle(
    "focus-composer",
    "Focus composer",
    !isComposerInputDisabled,
  );
  const editorField = useMemo(() => ({ title: focusComposerTitle }), [focusComposerTitle]);
  return (
    <form
      ref={formRef}
      className="px-4 pb-4"
      // A form action runs in a transition, so the sent message would show later than with Enter.
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <input
        ref={attachments.inputRef}
        type="file"
        aria-label="Add attachments"
        multiple
        accept={attachmentAccept}
        disabled={attachments.isDisabled}
        className="hidden"
        onChange={(event) => {
          addFiles(Array.from(event.target.files ?? []));
          event.currentTarget.value = "";
        }}
      />
      <ComposerSessionRows
        model={model}
        composerState={composerState}
        onHandoffCancelled={() => editorRef.current?.focus()}
      />
      <div
        className={composerCardClassName({
          isWaitingInput: activity.isWaitingInput,
          isInputMuted: isComposerInputDisabled,
        })}
      >
        {activity.isSessionWorking && !activity.isWaitingInput ? (
          <BorderRay
            strokeWidth={2.6}
            rayLengthRatio={0.12}
            {...(activity.accentColor ? { color: activity.accentColor } : {})}
          />
        ) : null}
        <div className="relative z-10">
          <PendingFeedbackRow
            citationOwnerKey={delivery.citationOwnerKey}
            commentOwnerKey={delivery.commentOwnerKey}
          />
          <AgentChatComposerPendingNotices
            pendingSendItems={delivery.pendingSendItems}
            pendingSendBlockedReason={pendingSendBlockedReason}
          />
          <AgentChatComposerAttachments
            draft={draft}
            attachmentErrors={attachmentErrors}
            hasSlashAttachmentConflict={hasSlashAttachmentConflict}
            onRemoveAttachment={attachments.remove}
          />
          <MemoizedComposerEditor
            ref={editorRef}
            draftKey={draftKey}
            draft={draft}
            onDraftChange={handleDraftChange}
            onSubmit={submitFromEditor}
            onAddFiles={addFiles}
            catalog={model.promptInput}
            placeholder={placeholder}
            disabled={isComposerInputDisabled}
            promptRecall={promptRecall}
            prediction={prediction}
            field={editorField}
          />

          <SendNotice reason={sendBlockedReason} />
          <AgentChatComposerControls
            controls={modelControls}
            handoffSelection={handoffSelection}
            onPickAttachments={attachments.openPicker}
            attachmentIntakeDisabled={attachments.isDisabled}
            hardModelPickerReadOnlyReason={hardModelPickerReadOnlyReason}
            contextUsage={activity.contextUsage}
            canStopSession={activity.canStopSession}
            onStopSession={activity.onStopSession}
            sendDisabled={sendDisabled}
            startsFirstMessage={activity.startsFirstMessage === true}
          />
        </div>
      </div>
    </form>
  );
}

/** What the session shows above the composer: its queue, its background work, and its goal. */
function ComposerSessionRows({
  model: { activity, delivery, displayedSessionKey, modelControls, promptInput },
  composerState,
  onHandoffCancelled,
}: {
  model: AgentChatComposerModel;
  composerState: ComposerState;
  onHandoffCancelled: () => void;
}): ReactElement {
  return (
    <>
      {/* Queue controls stay available while the runtime cannot receive messages. */}
      {delivery.messageQueue ? (
        <AgentChatMessageQueue
          model={delivery.messageQueue}
          displayedSessionKey={displayedSessionKey}
          steerContext={composerState}
          catalog={promptInput}
        />
      ) : null}
      <AgentChatBackgroundTaskBar
        model={activity.isReadOnly ? null : activity.backgroundTasks}
        scope={displayedSessionKey}
      />
      <AgentChatGoalRow
        model={activity.isReadOnly ? null : activity.goalRow}
        scope={activity.goalRowScope}
      />
      <RuntimeHandoffCue
        runnerId={modelControls.modelPicker.runnerId}
        notice={delivery.handoff?.notice}
        sourceModel={modelControls.selectedModelDescriptor?.modelName}
        currentRuntime={delivery.handoff?.identity?.runtimeKind}
        onCancelled={onHandoffCancelled}
      />
    </>
  );
}

/** Lets the terminals of the page add their selected output to the draft, at its caret. */
function useTerminalTarget({
  targetKey,
  editorRef,
  enabled,
  onAppended,
}: {
  targetKey: string;
  editorRef: RefObject<ComposerEditorHandle | null>;
  enabled: boolean;
  onAppended: () => void;
}): void {
  const connectionId = useComposerTerminalTargetConnectionId();
  const sessionView = use(SessionViewContext);
  const draftWriter = useMemo(
    () => ({
      targetKey,
      insert: (excerpt: TerminalExcerpt) => editorRef.current?.insert(excerpt) ?? false,
    }),
    [editorRef, targetKey],
  );
  const bindingKey =
    connectionId === null
      ? null
      : createTerminalChatBindingKey([
          String(connectionId),
          sessionView?.id ?? "standalone",
          targetKey,
        ]);
  usePublishComposerTerminalTarget(
    useGuardedTerminalChatTarget({ bindingKey, draftWriter, enabled, onAppended }),
  );
}

/** The commands of the composer in the command palette and for the keyboard shortcuts. */
function useComposerCommands({
  model: { activity, displayedSessionKey },
  formRef,
  editorRef,
  sendBlockedReason,
  submit,
  attachments,
}: {
  model: AgentChatComposerModel;
  formRef: RefObject<HTMLFormElement | null>;
  editorRef: RefObject<ComposerEditorHandle | null>;
  sendBlockedReason: string | null;
  submit: () => void;
  attachments: Pick<ComposerAttachments, "isDisabled" | "openPicker">;
}): void {
  const shortcutActive = useSessionViewActive();
  const isVisible = useSessionViewShownReader();
  const isChild = isChildChat(use(SideChatContext));
  const target = { kind: "session", key: displayedSessionKey ?? "draft" } as const;
  useCommandPalettePageCommands(
    shortcutActive
      ? [
          {
            id: "focus-composer" as const,
            icon: MessageSquare,
            isVisible,
            keywords: ["message", "input"],
            target: { kind: "session", key: isChild ? "side-chat" : "main" },
            focusRoot: isChild
              ? () => formRef.current?.closest<HTMLElement>("[data-panel-owner]") ?? null
              : undefined,
            run: () => editorRef.current?.focus(),
          },
          {
            id: "session-send" as const,
            isVisible,
            keywords: ["submit", "send"],
            target,
            disabledReason: () => sendBlockedReason,
            run: submit,
          },
          {
            id: "session-stop" as const,
            isVisible,
            keywords: ["stop", "interrupt"],
            target,
            disabledReason: () => (activity.canStopSession ? null : "No run can be stopped."),
            run: activity.onStopSession,
          },
          {
            id: "session-attach" as const,
            isVisible,
            keywords: ["files", "attachment"],
            target,
            disabledReason: () => (attachments.isDisabled ? "Attachments are unavailable." : null),
            run: attachments.openPicker,
          },
        ]
      : [],
  );
}

// The selectors shrink and truncate their labels in a narrow pane. They have no border, so focus
// shows as a ring.
const COMPOSER_SELECTOR_TRIGGER_CLASS_NAME = cn(
  COMPOSER_QUIET_CONTROL_CLASS_NAME,
  "!h-7 !w-auto shrink !rounded-lg !border-transparent !bg-transparent text-xs hover:!bg-muted focus-visible:ring-2 data-[state=open]:!bg-muted",
);

const AgentChatComposerControls = memo(function AgentChatComposerControls({
  controls,
  handoffSelection,
  onPickAttachments,
  attachmentIntakeDisabled,
  hardModelPickerReadOnlyReason,
  contextUsage,
  canStopSession,
  onStopSession,
  sendDisabled,
  startsFirstMessage,
}: {
  controls: ComposerModelControls;
  handoffSelection: HandoffSelection | undefined;
  onPickAttachments: () => void;
  attachmentIntakeDisabled: boolean;
  hardModelPickerReadOnlyReason: string | null;
  sendDisabled: boolean;
  startsFirstMessage: boolean;
} & Pick<
  AgentChatComposerModel["activity"],
  "contextUsage" | "canStopSession" | "onStopSession"
>): ReactElement {
  const {
    speed,
    selectedModelSelection,
    agentOptions,
    modelPicker,
    variantOptions,
    onSelectAgent,
    onSelectVariant,
  } = controls;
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
}: {
  draft: AgentChatComposerDraft;
  attachmentErrors: Record<string, string>;
  hasSlashAttachmentConflict: boolean;
  onRemoveAttachment: (attachmentId: string) => void;
}): ReactElement | null {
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

function SendNotice({ reason }: { reason: string | null }): ReactElement | null {
  if (!reason) return null;
  return (
    <p role="status" className="px-3 pb-2 text-xs text-muted-foreground">
      {reason}
    </p>
  );
}

const INITIAL_AUTOFOCUS_STATE = createComposerAutofocusState();

function useAgentChatComposerFocus({
  editorRef,
  displayedSessionKey,
  isComposerInputDisabled,
}: {
  editorRef: RefObject<ComposerEditorHandle | null>;
  displayedSessionKey: string | null;
  isComposerInputDisabled: boolean;
}): () => void {
  const composerAutofocusStateRef = useRef(INITIAL_AUTOFOCUS_STATE);
  const isViewShown = useSessionViewShownReader();

  const focusComposerEditor = useCallback(
    (): boolean => isViewShown() && (editorRef.current?.focus() ?? false),
    [editorRef, isViewShown],
  );

  // The focus moves in the next frame, after the render that changes the draft.
  const scheduleComposerFocus = useCallback(() => {
    requestAnimationFrame(() => focusComposerEditor());
  }, [focusComposerEditor]);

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
      focusInsideComposer: editorRef.current?.hasFocus() ?? false,
    });
    composerAutofocusStateRef.current =
      autofocusResult.shouldFocus && !focusComposerEditor()
        ? {
            ...autofocusResult.nextState,
            pendingAutofocusSessionKey: displayedSessionKey,
            waitAnchor: activeElement,
          }
        : autofocusResult.nextState;
  }, [displayedSessionKey, focusComposerEditor, isComposerInputDisabled, editorRef, isViewShown]);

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
