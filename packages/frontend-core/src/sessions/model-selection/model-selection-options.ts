import {
  type AgentModelCatalog,
  type AgentModelSelection,
  canChangeLiveProfile,
  findCatalogModel,
  sessionModelDescriptor,
  disabledSelectionMessage,
} from "@openducktor/core";
import { toPrimaryAgentOptions } from "./catalog-select-options";
import type { SelectOption } from "../../lib/select-option";
import type { AgentChatMessage } from "../../types/agent-orchestrator";

type ModelSelectionOptions = {
  selectedModelEntry: AgentModelCatalog["models"][number] | null;
  agentProfileOptions: SelectOption[];
  variantOptions: SelectOption[];
};

export const resolveModelSelectionOptions = ({
  liveSession = false,
  selectionCatalog,
  selectedModelSelection,
}: {
  liveSession?: boolean;
  selectionCatalog: AgentModelCatalog | null;
  selectedModelSelection: AgentModelSelection | null;
}): ModelSelectionOptions => {
  const selectedModelEntry = liveSession
    ? sessionModelDescriptor(selectionCatalog, selectedModelSelection)
    : findCatalogModel(selectionCatalog, selectedModelSelection);
  const disabled =
    liveSession &&
    selectedModelSelection &&
    disabledSelectionMessage(selectionCatalog, selectedModelSelection);
  const profileOptions = toAgentProfileOptions(
    selectionCatalog,
    selectedModelSelection,
    liveSession,
  );
  return {
    selectedModelEntry,
    agentProfileOptions:
      !disabled && canChangeLiveProfile(selectedModelEntry, liveSession)
        ? profileOptions
        : profileOptions.map((option) => ({
            ...option,
            disabled: true,
            description: disabled || "Start a new session to change the agent profile.",
          })),
    variantOptions: disabled
      ? []
      : toVariantOptions(selectedModelEntry, selectedModelSelection, liveSession),
  };
};

type RunningTurnMessage = AgentChatMessage & {
  meta: Extract<NonNullable<AgentChatMessage["meta"]>, { kind: "user" }> & {
    providerId: string;
    modelId: string;
  };
};

const startsOrJoinsTurn = (message: AgentChatMessage | undefined): message is RunningTurnMessage =>
  message?.meta?.kind === "user" && Boolean(message.meta.providerId && message.meta.modelId);

/** The latest user message that names a model: it started or joined the running turn. */
export const findRunningTurnMessage = (
  messages: readonly AgentChatMessage[],
): RunningTurnMessage | null => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (startsOrJoinsTurn(message)) return message;
  }
  return null;
};

/** The catalog entry of the model of the running turn. */
export const findRunningTurnModelEntry = (
  selectionCatalog: AgentModelCatalog | null,
  messages: readonly AgentChatMessage[],
  runningTurnModel?: AgentModelSelection | null,
): AgentModelCatalog["models"][number] | null => {
  if (runningTurnModel === null) return null;
  return sessionModelDescriptor(
    selectionCatalog,
    runningTurnModel ?? findRunningTurnMessage(messages)?.meta,
  );
};

const toAgentProfileOptions = (
  selectionCatalog: AgentModelCatalog | null,
  selectedModelSelection: AgentModelSelection | null,
  liveSession: boolean,
): SelectOption[] => {
  const options = toPrimaryAgentOptions(selectionCatalog);
  const currentProfile = selectedModelSelection?.profileId;
  if (!currentProfile || options.some((option) => option.value === currentProfile)) {
    return options;
  }
  if (liveSession || options.length === 0) {
    options.unshift({
      value: currentProfile,
      label: currentProfile,
      description: "Current session profile",
      disabled: liveSession,
    });
  }
  return options;
};

export const modelEffortLabel = (value: string): string =>
  value === "persistent" ? "∞ Persistent" : value;

export const modelEffortOptions = (model: AgentModelCatalog["models"][number]): SelectOption[] =>
  model.variants.map((value) => {
    const description = model.variantDescriptions?.[value];
    const option: SelectOption = { value, label: modelEffortLabel(value) };
    if (description) option.description = description;
    return option;
  });

const toVariantOptions = (
  selectedModelEntry: AgentModelCatalog["models"][number] | null,
  selectedModelSelection: AgentModelSelection | null,
  liveSession: boolean,
): SelectOption[] => {
  if (!selectedModelEntry) {
    const selectedVariant = selectedModelSelection?.variant;
    if (selectedVariant && selectedVariant.trim().length > 0) {
      return [
        {
          value: selectedVariant,
          label: modelEffortLabel(selectedVariant),
        },
      ];
    }
    return [];
  }
  const { variants } = selectedModelEntry;
  const options = modelEffortOptions(selectedModelEntry);
  const currentVariant = selectedModelSelection?.variant;
  if (liveSession && currentVariant && !variants.includes(currentVariant)) {
    options.unshift({
      value: currentVariant,
      label: modelEffortLabel(currentVariant),
      disabled: true,
      description: "Current session effort",
    });
  }
  return options;
};
