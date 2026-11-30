import {
  type AgentMessageSubmitMode,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeDescriptor,
} from "@openducktor/contracts";
import type { AgentModelCatalog, AgentModelSelection } from "@openducktor/core";
import {
  type ModelSpeedTone,
  resolveModelTriggerSummary,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-presentation";
import { resolveModelSelectionOptions } from "@openducktor/frontend-core/sessions/model-selection/model-selection-options";

/** The placeholder of the message field and the hint that a screen reader reads with it. */
export type ComposerFieldText = { placeholder: string; hint: string | null };

/**
 * The field shows the placeholder of the composer policy, as the desktop composer: the trigger
 * keys, such as "@ for files; / for commands; $ for skills", or a state message, such as a pending
 * request. A screen reader reads the trigger keys as a sentence, and a state message as it is.
 */
export const composerFieldText = ({
  placeholder,
  hints,
}: {
  placeholder: string;
  /** The hints that the placeholder lists, or null when it tells the state of the session. */
  hints: readonly string[] | null;
}): ComposerFieldText => {
  if (hints === null) return { placeholder, hint: placeholder };
  return { placeholder, hint: hints.length > 0 ? `Type ${hints.join(", ")}.` : null };
};

/**
 * The look of the desktop Send button. It always shows: half transparent while there is nothing
 * to send or while send is closed, and with a loader while a send prepares.
 */
export type SendButtonState = "blocked" | "ready" | "busy";

export const sendButtonState = ({
  hasContent,
  sendDisabled,
  busy,
}: {
  /** True when the draft or the pending review comments have something to send. */
  hasContent: boolean;
  sendDisabled: boolean;
  busy: boolean;
}): SendButtonState => {
  if (busy) return "busy";
  return hasContent && !sendDisabled ? "ready" : "blocked";
};

/** One choice in the Send delivery menu while a session has ongoing work. */
export type SendDeliveryOption = {
  id: AgentMessageSubmitMode;
  title: string;
  detail: string;
  icon: "zap" | "list-plus";
  disabled: boolean;
};

/**
 * Delivery choices attached to Send while a session has ongoing work. Keeping both modes on Send
 * avoids shifting buttons in the composer bar while the user types, and lets the user still pick
 * the open mode when the primary mode is blocked.
 */
export type SendDeliveryMenu = {
  /** Primary mode first, then the alternate mode. Directly assignable to `ActionMenu` items. */
  items: readonly [SendDeliveryOption, SendDeliveryOption];
  /** True when primary send is blocked while the alternate mode is open, so a tap opens the menu. */
  openOnTap: boolean;
  /** The alternate option when it can send now, for screen-reader custom actions. */
  alternateAction: SendDeliveryOption | null;
  /** Screen-reader hint for Send, omitting gesture instructions while Send is disabled. */
  hint: string | null;
};

const deliveryMenuHint = ({
  openOnTap,
  primaryBlocked,
  baseHint,
}: {
  openOnTap: boolean;
  primaryBlocked: boolean;
  baseHint: string | null;
}): string | null => {
  if (openOnTap) {
    return baseHint ? `${baseHint} Tap for send options.` : "Tap for send options.";
  }
  if (!primaryBlocked) {
    return baseHint ?? "Hold for send options.";
  }
  return baseHint;
};

export const sendDeliveryMenu = ({
  turnActive,
  foregroundTurnActive,
  handoffSelected,
  primaryMode,
  primarySendDisabled,
  gateOpen,
  settingsReady,
  sendInputBlocked,
  defaultSendDisabled,
  queueBlockedReason = null,
  steerBlockedReason,
  baseHint = null,
}: {
  /** True while the session has ongoing work (foreground turn or active goal). */
  turnActive: boolean;
  /** True while a foreground turn runs. Steering checks apply only to a foreground turn. */
  foregroundTurnActive: boolean;
  /** True when sending hands off to another runtime; handoff always starts a new turn. */
  handoffSelected: boolean;
  primaryMode: AgentMessageSubmitMode;
  primarySendDisabled: boolean;
  gateOpen: boolean;
  settingsReady: boolean;
  /** Includes empty draft, submitting, disabled input, and slash/pending conflicts. */
  sendInputBlocked: boolean;
  /** Includes `sendInputBlocked` plus selected-model attachment/speed blocks. */
  defaultSendDisabled: boolean;
  /** Why queueing for the next turn is blocked (such as an unsupported attachment), or null. */
  queueBlockedReason?: string | null | undefined;
  /** Draft-aware reason why steering the running turn is blocked, or null when allowed. */
  steerBlockedReason: string | null;
  /** Existing Send accessibility hint (such as why send is blocked), or null. */
  baseHint?: string | null | undefined;
}): SendDeliveryMenu | null => {
  if (!turnActive || handoffSelected) return null;
  const baseBlocked = !gateOpen || !settingsReady;
  const queueDisabled = baseBlocked || defaultSendDisabled;
  const effectiveSteerBlockedReason = foregroundTurnActive ? steerBlockedReason : null;
  const steerDisabled =
    baseBlocked ||
    (foregroundTurnActive
      ? sendInputBlocked || effectiveSteerBlockedReason !== null
      : defaultSendDisabled);

  const queueOption: SendDeliveryOption = {
    id: "default",
    title: "Queue message",
    detail: (queueDisabled ? queueBlockedReason : null) ?? "Send when this turn ends",
    icon: "list-plus",
    disabled: queueDisabled,
  };
  const steerOption: SendDeliveryOption = {
    id: "steer",
    title: "Steer message",
    detail: effectiveSteerBlockedReason ?? "Send into the running turn",
    icon: "zap",
    disabled: steerDisabled,
  };
  const items: readonly [SendDeliveryOption, SendDeliveryOption] =
    primaryMode === "steer" ? [steerOption, queueOption] : [queueOption, steerOption];
  const primaryBlocked = primarySendDisabled || items[0].disabled;
  const secondaryOption = items[1];
  const openOnTap = primaryBlocked && !secondaryOption.disabled;
  return {
    items,
    openOnTap,
    alternateAction: secondaryOption.disabled ? null : secondaryOption,
    hint: deliveryMenuHint({ openOnTap, primaryBlocked, baseHint }),
  };
};

/** The look of the composer card: the warning outline while the session waits for input. */
export type ComposerCardState = "waiting" | "muted" | "active";

export const composerCardState = ({
  isWaitingInput,
  inputDisabled,
  isSubmitting,
}: {
  isWaitingInput: boolean;
  inputDisabled: boolean;
  isSubmitting: boolean;
}): ComposerCardState => {
  if (isWaitingInput) return "waiting";
  // A send keeps the card active while it locks the field.
  return inputDisabled && !isSubmitting ? "muted" : "active";
};

/** The text of the model control: runtime profile, model name, effort, speed tone, and a11y label. */
export type ComposerModelText = {
  label: string;
  /** The OpenCode profile label, which the model control shows before the model name. */
  profile: string | null;
  /** The effort level, which the model control shows after the model name. */
  effort: string | null;
  /** The active speed tone; non-standard tones show a colored zap icon. */
  speedTone: ModelSpeedTone;
  /** The full accessible label including runtime, profile, model, effort, and speed. */
  accessibilityLabel: string;
};

export const composerModelText = ({
  selectedModel,
  modelName,
  catalog,
  runtime,
}: {
  selectedModel: AgentModelSelection | null;
  /** The catalog name of the selected model, when the catalog has the model. */
  modelName: string | undefined;
  catalog: AgentModelCatalog | null;
  runtime?: RuntimeDescriptor | null | undefined;
}): ComposerModelText => {
  const resolvedRuntime =
    runtime ??
    catalog?.runtime ??
    (selectedModel?.runtimeKind ? RUNTIME_DESCRIPTORS_BY_KIND[selectedModel.runtimeKind] : null);
  const options = selectedModel
    ? resolveModelSelectionOptions({
        liveSession: true,
        selectionCatalog: catalog,
        selectedModelSelection: selectedModel,
      })
    : null;
  const summary = resolveModelTriggerSummary({
    runtime: resolvedRuntime,
    catalog,
    selection: selectedModel,
    profileOptions: options?.agentProfileOptions,
    effortOptions: options?.variantOptions,
    placeholder: "Model",
  });
  return {
    label: selectedModel ? (modelName ?? summary.modelLabel) : "Model",
    profile: summary.profileLabel,
    effort: summary.effortLabel,
    speedTone: summary.speedTone,
    accessibilityLabel: selectedModel ? summary.ariaLabel : "Select model",
  };
};
