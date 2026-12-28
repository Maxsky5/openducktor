import type { SessionMentionScope } from "./session-mentions";
import type { PullRequestPickerSource } from "./pull-request-picker";
import type { AgentMessageSubmitMode, AgentSessionGoalStatus } from "@openducktor/contracts";
import type { AgentModelAttachmentSupport, AgentModelCatalog } from "@openducktor/core";
import { isChildChat, SideChatContext } from "../side-chats";
import { sideChatQuestion } from "../side-chat-model";
import { use, useMemo } from "react";
import { validateComposerAttachments } from "../../drafts/agent-chat-attachments";
import {
  type AgentChatComposerDraft,
  draftHasSlashCommandSegment,
  isComposerDraftEmpty,
} from "../../drafts/agent-chat-composer-draft";
import type { ComposerPredictionModel } from "./composer-prediction";
import { draftHasMeaningfulContent } from "../../drafts/agent-chat-composer-message-parts";
import { blockedSpeedReason } from "../model-selection/model-picker-presentation";
import type { SpeedControlModel } from "../model-selection/use-speed-control";
import {
  draftSteerBlockedReason,
  hasForegroundTurn,
  hasOngoingWork,
  steersRunningTurn,
} from "../send/agent-chat-steering";
import type {
  AgentChatMessageQueueModel,
  AgentChatPendingSendGroup,
} from "../send/agent-chat.types";
import type { HandoffSelection } from "../send/runtime-handoff";
import { promoteTypedGoalCommand } from "../goals/goal-send-rules";
import { hasPendingSendItems, readPendingSendBlockedReason } from "./agent-chat-pending-send";

/** The chat state that decides what the composer allows. */
export type ComposerPolicyModel = {
  selectedModelDescriptor?: AgentModelCatalog["models"][number] | null | undefined;
  runningTurnModel: AgentModelCatalog["models"][number] | null;
  isSessionWorking: boolean;
  /** True while the session runs a turn in the foreground. */
  foregroundTurnActive?: boolean | undefined;
  isSending: boolean;
  isStarting: boolean;
  isInteractionEnabled: boolean;
  isReadOnly: boolean;
  canSend?: boolean | undefined;
  /** True while only the attach of the session closes Send. A prediction then shows already. */
  isSettling?: boolean | undefined;
  isWaitingInput: boolean;
  isResumingSession: boolean;
  speed: SpeedControlModel | null;
  pendingSendItems?: readonly AgentChatPendingSendGroup[] | undefined;
  /** True when the rules of a picked `/goal` also apply to a typed one. */
  typedGoalIsCommand: boolean;
  supportsAttachments: boolean;
  /** Why the session cannot steer the running turn now, or null when it can. */
  steerBlockedReason: string | null;
  supportsFileSearch: boolean;
  supportsSubagentReferences: boolean;
  /** Sources for session links and model mentions in the workspace. */
  sessionMentionScope: SessionMentionScope | null;
  supportsSlashCommands: boolean;
  supportsSkillReferences: boolean;
  /** Where `#` finds pull requests, with every runtime, or null for a composer without one. */
  pullRequestSource: PullRequestPickerSource | null;
  readOnlyReason: string | null;
  waitingInputPlaceholder?: string | null | undefined;
  messageQueue: AgentChatMessageQueueModel | null;
  /** The goal of the session, or null when it has none. */
  goalRow?: { readonly status: AgentSessionGoalStatus } | null | undefined;
  /** External reason blocking Send while keeping the composer editable, or null. */
  externalSendBlockedReason?: string | null | undefined;
  /** The predicted next prompt of the session. Only main session composers pass it. */
  composerPrediction?: ComposerPredictionModel | null | undefined;
};

/** Readiness and blocked reason for one submit mode (`default` queue or `steer`). */
export type ComposerDeliveryModeState = {
  disabled: boolean;
  blockedReason: string | null;
};

export type ComposerPolicy = {
  isSubmitting: boolean;
  isComposerInputDisabled: boolean;
  placeholder: string;
  /**
   * The trigger and key hints that the placeholder lists, or null while the placeholder tells
   * the state of the chat, such as a pending request. Empty when the chat offers no hint.
   */
  placeholderHints: readonly string[] | null;
  supportsAttachments: boolean;
  attachmentSupport: AgentModelAttachmentSupport | undefined;
  /** Pickers can offer these additional kinds when the draft can steer a running turn. */
  steerAttachmentSupport: AgentModelAttachmentSupport | undefined;
  attachmentErrors: Record<string, string>;
  hasSlashAttachmentConflict: boolean;
  sendInputBlocked: boolean;
  defaultSendDisabled: boolean;
  sendDisabled: boolean;
  sendBlockedReason: string | null;
  /** Per-mode send readiness for Queue (`default`) and Steer (`steer`). */
  deliveryModes: Record<AgentMessageSubmitMode, ComposerDeliveryModeState>;
  /** Why the pending items, such as review comments or annotations, block Send, or null. */
  pendingSendBlockedReason: string | null;
  /**
   * The prediction that the composer shows in place of its placeholder, or null. The session is
   * idle and ready, and the draft and the pending items are empty.
   */
  prediction: ComposerPredictionModel | null;
};

export type ComposerPolicyInput = {
  model: ComposerPolicyModel;
  handoffSelection?: Pick<HandoffSelection, "descriptor" | "supportsAttachments"> | undefined;
  draft: AgentChatComposerDraft;
  primaryMode: AgentMessageSubmitMode;
  settingsReady: boolean;
  /**
   * The key label that steers, such as "⌘ Enter". The placeholder then names the keys that queue
   * and steer. Null leaves the key hints out, for a client without that shortcut.
   */
  steerShortcutLabel: string | null;
};

const deriveComposerPolicy = ({
  model,
  handoffSelection,
  draft,
  primaryMode,
  settingsReady,
  steerShortcutLabel,
  supportsAttachments,
  attachmentSupport,
  attachmentErrors,
  defaultAttachmentErrors,
  hasBlockingAttachments,
  hasSlashAttachmentConflict,
  pendingSendBlockedReason,
  canSteerForeground,
  steersTurn,
}: ComposerPolicyInput &
  ReturnType<typeof useAttachmentPolicy> & {
    canSteerForeground: boolean;
    steersTurn: boolean;
  }): ComposerPolicy => {
  const isSubmitting = composerIsSubmitting(model);
  const isComposerInputDisabled = composerInputDisabledFor(model);
  const speedBlockedReason = blockedSpeedReason(model.speed);
  const turnSpeedBlockedReason = steersTurn ? null : speedBlockedReason;
  const externalBlockedReason = model.externalSendBlockedReason ?? null;
  const settingsBlockedReason = settingsReady
    ? null
    : "Load session settings before sending. Use Retry settings if the read failed.";

  // The composer cannot send now, whatever the draft holds.
  const inputBlocked =
    model.canSend === false ||
    externalBlockedReason !== null ||
    isSubmitting ||
    isComposerInputDisabled;
  // Send opens a moment after a settling session shows. A prediction that waits for it would
  // change the height of the composer.
  const predictionBlocked =
    (model.canSend === false && !model.isSettling) ||
    externalBlockedReason !== null ||
    isSubmitting ||
    isComposerInputDisabled;
  const sendInputBlocked =
    inputBlocked ||
    hasSlashAttachmentConflict ||
    pendingSendBlockedReason !== null ||
    !hasComposerSendContent(draft, model.pendingSendItems);
  const defaultSendDisabled =
    sendInputBlocked || hasBlockingAttachments || speedBlockedReason !== null;
  const runningSteerBlockedReason = canSteerForeground
    ? (model.steerBlockedReason ?? draftSteerBlockedReason(draft, model))
    : null;
  const steerBlockedReason = steersTurn ? runningSteerBlockedReason : null;
  const sendBlockedReason =
    settingsBlockedReason ?? externalBlockedReason ?? steerBlockedReason ?? turnSpeedBlockedReason;
  const sendDisabled =
    !settingsReady ||
    sendInputBlocked ||
    steerBlockedReason !== null ||
    turnSpeedBlockedReason !== null ||
    Object.keys(attachmentErrors).length > 0;
  const defaultAttachmentError = Object.values(defaultAttachmentErrors)[0] ?? null;
  const defaultModeState: ComposerDeliveryModeState = {
    disabled: !settingsReady || defaultSendDisabled,
    blockedReason:
      settingsBlockedReason ??
      externalBlockedReason ??
      speedBlockedReason ??
      defaultAttachmentError,
  };
  const steerModeState: ComposerDeliveryModeState = canSteerForeground
    ? {
        disabled:
          !settingsReady ||
          sendInputBlocked ||
          runningSteerBlockedReason !== null ||
          (steersTurn && Object.keys(attachmentErrors).length > 0),
        blockedReason: settingsBlockedReason ?? externalBlockedReason ?? runningSteerBlockedReason,
      }
    : defaultModeState;
  const placeholder = composerPlaceholderFor(model, primaryMode, settingsReady, steerShortcutLabel);
  const prediction = model.composerPrediction;
  const offersPrediction =
    prediction !== null &&
    prediction !== undefined &&
    settingsReady &&
    !handoffSelection &&
    !predictionBlocked &&
    !hasOngoingWork(model) &&
    (model.messageQueue?.queue?.entries.length ?? 0) === 0 &&
    !hasPendingSendItems(model.pendingSendItems) &&
    isComposerDraftEmpty(draft);

  return {
    isSubmitting,
    isComposerInputDisabled,
    placeholder: placeholder.text,
    placeholderHints: placeholder.hints,
    supportsAttachments,
    attachmentSupport,
    steerAttachmentSupport:
      canSteerForeground && model.steerBlockedReason === null
        ? model.runningTurnModel?.attachmentSupport
        : undefined,
    attachmentErrors,
    hasSlashAttachmentConflict,
    sendInputBlocked,
    defaultSendDisabled,
    sendDisabled,
    sendBlockedReason,
    deliveryModes: {
      default: defaultModeState,
      steer: steerModeState,
    },
    pendingSendBlockedReason,
    // The session model keeps its identity across renders, so memoized editors do not render again.
    prediction: offersPrediction ? prediction : null,
  };
};

/** Decides the placeholder and which composer actions are open for the draft. */
export function useComposerPolicy({
  model,
  handoffSelection,
  draft: composerDraft,
  primaryMode,
  settingsReady,
  steerShortcutLabel,
}: ComposerPolicyInput): ComposerPolicy {
  const draft = model.typedGoalIsCommand ? promoteTypedGoalCommand(composerDraft) : composerDraft;
  const canSteerForeground = !handoffSelection && hasForegroundTurn(model);
  const steersTurn = canSteerForeground && steersRunningTurn(primaryMode, true);
  const scope = use(SideChatContext);
  const attachmentPolicy = useAttachmentPolicy(
    model,
    draft,
    steersTurn,
    handoffSelection,
    scope?.kind === "delegated",
  );
  const policy = deriveComposerPolicy({
    model,
    handoffSelection,
    draft,
    primaryMode,
    settingsReady,
    steerShortcutLabel,
    ...attachmentPolicy,
    canSteerForeground,
    steersTurn,
  });
  // Waiting for input only blocks sends to the parent. Keep the editor open for /side.
  if (
    scope &&
    !isChildChat(scope) &&
    scope.supported &&
    model.isWaitingInput &&
    !model.isReadOnly
  ) {
    policy.isComposerInputDisabled = false;
  }
  if (scope?.kind === "delegated" || !sideChatQuestion(draft)) return policy;
  const blockedReason = Object.values(attachmentPolicy.defaultAttachmentErrors)[0] ?? null;
  const disabled = policy.isComposerInputDisabled || blockedReason !== null;
  const mode = { disabled, blockedReason };
  return {
    ...policy,
    deliveryModes: { default: mode, steer: mode },
    sendInputBlocked: disabled,
    sendDisabled: disabled,
    defaultSendDisabled: disabled,
    sendBlockedReason: blockedReason,
    hasSlashAttachmentConflict: false,
    pendingSendBlockedReason: null,
  };
}

function useAttachmentPolicy(
  model: ComposerPolicyModel,
  draft: AgentChatComposerDraft,
  steersTurn: boolean,
  handoffSelection: ComposerPolicyInput["handoffSelection"],
  delegated: boolean,
) {
  const supportsAttachments =
    !delegated && (handoffSelection?.supportsAttachments ?? model.supportsAttachments);
  const descriptor = handoffSelection?.descriptor ?? model.selectedModelDescriptor;
  const attachmentSupport = descriptor?.attachmentSupport;
  const waitingForModel = model.canSend === false && !descriptor;
  const defaultAttachmentErrors = useMemo(
    () =>
      waitingForModel
        ? {}
        : validateComposerAttachments(draft.attachments ?? [], attachmentSupport),
    [draft.attachments, attachmentSupport, waitingForModel],
  );
  const attachmentErrors = useMemo(
    () =>
      steersTurn
        ? validateComposerAttachments(
            draft.attachments ?? [],
            model.runningTurnModel?.attachmentSupport,
            "The model of the running turn",
          )
        : defaultAttachmentErrors,
    [
      draft.attachments,
      model.runningTurnModel?.attachmentSupport,
      steersTurn,
      defaultAttachmentErrors,
    ],
  );
  const hasBlockingAttachments = Object.keys(defaultAttachmentErrors).length > 0;
  const hasSlashAttachmentConflict =
    (draft.attachments ?? []).length > 0 && draftHasSlashCommandSegment(draft);
  const pendingSendBlockedReason = readPendingSendBlockedReason({
    groups: model.pendingSendItems,
    draft,
    supportsAttachments,
    attachmentSupport: steersTurn ? model.runningTurnModel?.attachmentSupport : attachmentSupport,
  });
  return {
    supportsAttachments,
    attachmentSupport,
    attachmentErrors,
    defaultAttachmentErrors,
    hasBlockingAttachments,
    hasSlashAttachmentConflict,
    pendingSendBlockedReason,
  };
}

/** The placeholder text, and the hints that it lists, or null for a state message. */
type ComposerPlaceholder = { text: string; hints: string[] | null };

const composerPlaceholderFor = (
  model: ComposerPolicyModel,
  primaryMode: AgentMessageSubmitMode,
  settingsReady: boolean,
  steerShortcutLabel: string | null,
): ComposerPlaceholder => {
  const {
    supportsFileSearch,
    supportsSubagentReferences,
    supportsSlashCommands,
    supportsSkillReferences,
    pullRequestSource,
    isReadOnly,
    readOnlyReason,
    isWaitingInput,
    waitingInputPlaceholder,
  } = model;
  if (isWaitingInput) {
    return {
      text: waitingInputPlaceholder ?? "Resolve the pending request above to continue",
      hints: null,
    };
  }
  if (isReadOnly && readOnlyReason) return { text: readOnlyReason, hints: null };
  if (!settingsReady) return { text: "Load session settings before sending", hints: null };

  const references = [
    supportsFileSearch ? "files" : null,
    supportsSubagentReferences ? "subagents" : null,
    model.sessionMentionScope?.directory ? "sessions" : null,
    model.sessionMentionScope?.modelCheckout ? "models" : null,
  ].filter((reference): reference is string => reference !== null);
  const referenceHint =
    references.length === 0
      ? null
      : `@ for ${references.length === 1 ? references[0] : `${references.slice(0, -1).join(", ")} and ${references.at(-1)}`}`;
  const hints = [
    referenceHint,
    supportsSlashCommands ? "/ for commands" : null,
    supportsSkillReferences ? "$ for skills" : null,
    pullRequestSource !== null ? "# for PRs" : null,
    ...(steerShortcutLabel === null
      ? []
      : queuePlaceholderParts(model, primaryMode, steerShortcutLabel)),
  ].filter((part): part is string => Boolean(part));
  return { text: hints.length > 0 ? hints.join("; ") : "Type a message", hints };
};

const queuePlaceholderParts = (
  model: ComposerPolicyModel,
  primaryMode: AgentMessageSubmitMode,
  steerShortcutLabel: string,
): string[] => {
  const queueKey = primaryMode === "default" ? "Enter" : steerShortcutLabel;
  const steerKey = primaryMode === "steer" ? "Enter" : steerShortcutLabel;
  const turnActive = hasOngoingWork(model);
  if (turnActive && model.steerBlockedReason) return [`${queueKey} to queue`];
  const hasQueuedMessages = (model.messageQueue?.queue?.entries.length ?? 0) > 0;
  if (!turnActive && !hasQueuedMessages) return [];
  const steerAction = turnActive ? "steer" : "send now";
  if (primaryMode === "steer") {
    return [`${steerKey} to ${steerAction}`, `${queueKey} to queue`];
  }
  return [`${queueKey} to queue`, `${steerKey} to ${steerAction}`];
};

/** The draft or the pending review items give the next message its content. */
export const hasComposerSendContent = (
  draft: AgentChatComposerDraft,
  pendingSendItems: ComposerPolicyModel["pendingSendItems"],
): boolean => {
  return draftHasMeaningfulContent(draft) || hasPendingSendItems(pendingSendItems);
};

const composerInputDisabledFor = ({
  isInteractionEnabled,
  isReadOnly,
  isWaitingInput,
  isResumingSession,
}: ComposerPolicyModel): boolean => {
  return !isInteractionEnabled || isReadOnly || isWaitingInput || isResumingSession;
};

const composerIsSubmitting = (model: ComposerPolicyModel): boolean =>
  (model.isSending && !hasForegroundTurn(model)) || model.isStarting;
