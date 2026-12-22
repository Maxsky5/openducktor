import {
  type AgentMessageSubmitMode,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeDescriptor,
} from "@openducktor/contracts";
import type { AgentModelCatalog, AgentModelSelection } from "@openducktor/core";
import type {
  ComposerDeliveryModeState,
  ComposerPolicy,
  ComposerPolicyModel,
} from "@openducktor/frontend-core/sessions/composer/agent-chat-composer-policy";
import {
  type ModelSpeedTone,
  resolveModelTriggerSummary,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-presentation";
import { resolveModelSelectionOptions } from "@openducktor/frontend-core/sessions/model-selection/model-selection-options";
import type {
  AgentChatPendingSendGroup,
  AgentChatPendingSendGroupKey,
} from "@openducktor/frontend-core/sessions/send/agent-chat.types";

/** Above this scale a suggestion row has room for only its title. */
export const COMPOSER_LARGE_TYPE_THRESHOLD = 1.3;

/** The editor of a composer card, with the tallest field and every control, needs less than this. */
const UNBOUND_COMPOSER_HEIGHT = 480;

/**
 * The column height that bounds a composer, or 0 when the column is too high to bound it. A resize
 * of a high column, such as its first layout, then renders no composer.
 */
export const composerBoundingHeight = (columnHeight: number): number =>
  columnHeight < UNBOUND_COMPOSER_HEIGHT ? columnHeight : 0;

/** The placeholder of the message field and the hint that a screen reader reads with it. */
export type ComposerFieldText = { placeholder: string; hint: string | null };

/**
 * Show compact trigger labels and keep the full hint for screen readers. A low window has room for
 * one line, so it shows only the first hint.
 */
export const composerFieldText = (
  {
    placeholder,
    placeholderHints: hints,
  }: Pick<ComposerPolicy, "placeholder" | "placeholderHints">,
  model: Pick<
    ComposerPolicyModel,
    | "supportsFileSearch"
    | "supportsSubagentReferences"
    | "sessionMentionScope"
    | "supportsSlashCommands"
    | "supportsSkillReferences"
    | "pullRequestSource"
  >,
  firstHintOnly = false,
): ComposerFieldText => {
  if (hints === null) return { placeholder, hint: placeholder };
  const { sessionMentionScope } = model;
  const references: string[] = [];
  if (model.supportsFileSearch) references.push("files");
  else if (model.supportsSubagentReferences) references.push("subagents");
  else if (sessionMentionScope?.directory) references.push("sessions");
  if (sessionMentionScope?.modelCheckout) references.push("models");
  const parts = [
    references.length ? `@ ${references.join(", ")}` : null,
    model.supportsSlashCommands ? "/ commands" : null,
    model.supportsSkillReferences ? "$ skills" : null,
    model.pullRequestSource ? "# PRs" : null,
  ].filter(Boolean);
  return {
    placeholder: firstHintOnly ? (parts[0] ?? placeholder) : parts.join(" · ") || placeholder,
    hint: hints.length > 0 ? `Type ${hints.join(", ")}.` : null,
  };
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
type SendDeliveryOption = {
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
  /** True while the Send menu can open (ongoing work without a pending runtime handoff). */
  enabled: boolean;
  /** Primary mode first, then the alternate mode. Directly assignable to `ActionMenu` items. */
  items: readonly [SendDeliveryOption, SendDeliveryOption];
  /** True when primary send is blocked while the alternate mode is open, so a tap opens the menu. */
  openOnTap: boolean;
  /** The alternate option when the menu is enabled and it can send now, for screen-reader actions. */
  alternateAction: SendDeliveryOption | null;
  /** Screen-reader hint for Send, omitting gesture instructions while Send is disabled or idle. */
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
  handoffSelected,
  primaryMode,
  gateOpen,
  deliveryModes,
  baseHint = null,
}: {
  /** True while the session has ongoing work (foreground turn or active goal). */
  turnActive: boolean;
  /** True when sending hands off to another runtime; handoff always starts a new turn. */
  handoffSelected: boolean;
  primaryMode: AgentMessageSubmitMode;
  gateOpen: boolean;
  /** Per-mode send readiness from `useComposerPolicy`. */
  deliveryModes: Record<AgentMessageSubmitMode, ComposerDeliveryModeState>;
  /** Existing Send accessibility hint (such as why send is blocked), or null. */
  baseHint?: string | null | undefined;
}): SendDeliveryMenu => {
  const enabled = turnActive && !handoffSelected;
  const queueDisabled = !gateOpen || deliveryModes.default.disabled;
  const steerDisabled = !gateOpen || deliveryModes.steer.disabled;

  const queueOption: SendDeliveryOption = {
    id: "default",
    title: "Queue message",
    detail:
      (queueDisabled ? deliveryModes.default.blockedReason : null) ?? "Send when this turn ends",
    icon: "list-plus",
    disabled: queueDisabled,
  };
  const steerOption: SendDeliveryOption = {
    id: "steer",
    title: "Steer message",
    detail:
      (steerDisabled ? deliveryModes.steer.blockedReason : null) ?? "Send into the running turn",
    icon: "zap",
    disabled: steerDisabled,
  };
  const items: readonly [SendDeliveryOption, SendDeliveryOption] =
    primaryMode === "steer" ? [steerOption, queueOption] : [queueOption, steerOption];
  if (!enabled) {
    return {
      enabled: false,
      items,
      openOnTap: false,
      alternateAction: null,
      hint: baseHint,
    };
  }
  const primaryBlocked = items[0].disabled;
  const secondaryOption = items[1];
  const openOnTap = primaryBlocked && !secondaryOption.disabled;
  return {
    enabled: true,
    items,
    openOnTap,
    alternateAction: secondaryOption.disabled ? null : secondaryOption,
    hint: deliveryMenuHint({ openOnTap, primaryBlocked, baseHint }),
  };
};

/**
 * The save warnings of the pending items that the next message carries, as the desktop composer
 * shows them: one for each group, such as the review comments, that the device could not save.
 * The user can then send the items before the app closes.
 */
export const pendingSendWarnings = (
  groups: readonly AgentChatPendingSendGroup[],
): { key: AgentChatPendingSendGroupKey; warning: string }[] =>
  groups.flatMap((group) => (group.warning ? [{ key: group.key, warning: group.warning }] : []));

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
