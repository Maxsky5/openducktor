import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import type { SessionPromptInput } from "@openducktor/frontend-core/sessions/composer/prompt-input/use-session-prompt-input";
import type { AgentChatSend } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import { useSharedValue } from "@openducktor/frontend-core/lib/use-shared-value";
import { useMemo } from "react";
import type { usePendingSendContext } from "@/features/agent-chat-composer/use-pending-send-context";
import { useStableCallback } from "@/lib/use-stable-callback";
import type { AgentOperationsContextValue } from "@/types/state-slices";
import { resolveAgentSessionAccentColor } from "../agent-accent-color";
import type {
  AgentChatComposerModel,
  ComposerActivity,
  ComposerModelControls,
} from "./agent-chat.types";
import type { ComposerCatalog } from "./composer-editor/composer-catalog";

/** The model, profile, and effort that the picker of a chat holds, and how it changes them. */
export type ComposerModelPicker = Pick<
  ComposerModelControls,
  "speed" | "variantOptions" | "modelPicker"
> & {
  selection: ComposerModelControls["selectedModelSelection"];
  selectedModelEntry: Required<ComposerModelControls>["selectedModelDescriptor"];
  agentProfileOptions: ComposerModelControls["agentOptions"];
  handleSelectAgentProfile: ComposerModelControls["onSelectAgent"];
  handleSelectVariant: ComposerModelControls["onSelectVariant"];
};

/** The model controls of a composer, from the picker of its chat. */
export function useComposerModelControls({
  selection,
  speed,
  selectedModelEntry,
  agentProfileOptions,
  variantOptions,
  handleSelectAgentProfile,
  handleSelectVariant,
  modelPicker,
}: ComposerModelPicker): ComposerModelControls {
  return useMemo(
    () => ({
      selectedModelSelection: selection,
      selectedModelDescriptor: selectedModelEntry,
      speed,
      agentOptions: agentProfileOptions,
      variantOptions,
      modelPicker,
      onSelectAgent: handleSelectAgentProfile,
      onSelectVariant: handleSelectVariant,
    }),
    [
      agentProfileOptions,
      handleSelectAgentProfile,
      handleSelectVariant,
      modelPicker,
      selectedModelEntry,
      selection,
      speed,
      variantOptions,
    ],
  );
}

type SessionComposerInput = Pick<
  AgentChatComposerModel,
  "displayedSessionKey" | "draftScope" | "modelControls"
> &
  Pick<ComposerCatalog, "pullRequestSource" | "sessionMentionScope"> & {
    /** The runtime session, or null before the chat has one. */
    identity: AgentSessionIdentity | null;
    stopSession: AgentOperationsContextValue["stopAgentSession"];
    promptInput: SessionPromptInput;
    activity: Omit<ComposerActivity, "onStopSession" | "accentColor">;
    send: AgentChatSend;
    /** The chat cannot change its queued messages, so the queue does not show. */
    hidesQueue: boolean;
    pendingSend: Pick<
      ReturnType<typeof usePendingSendContext>,
      "onSend" | "pendingSendItems" | "citationOwnerKey" | "commentOwnerKey"
    >;
    composerPrediction: ComposerPredictionModel | null;
  };

/**
 * The composer of a task session or a workspace chat. Each group changes only with the values that
 * it shows, so a streamed message does not render the composer again.
 */
export function useSessionComposerModel({
  displayedSessionKey,
  draftScope,
  identity,
  stopSession,
  modelControls,
  promptInput,
  pullRequestSource,
  sessionMentionScope,
  activity,
  send,
  hidesQueue,
  pendingSend,
  composerPrediction,
}: SessionComposerInput): AgentChatComposerModel {
  const onStopSession = useStableCallback((): void => {
    // The stop operation shows its own error.
    if (identity) void stopSession(identity).catch(() => undefined);
  });
  const catalog = useMemo<ComposerCatalog>(
    () => ({ ...promptInput, pullRequestSource, sessionMentionScope }),
    [promptInput, pullRequestSource, sessionMentionScope],
  );
  const { isReadOnly } = activity;
  const stableActivity = useSharedValue<ComposerActivity>({
    ...activity,
    // The composer of a session that starts takes text before the session can answer.
    isInteractionEnabled: activity.isInteractionEnabled || activity.isStarting,
    onStopSession,
    accentColor: resolveAgentSessionAccentColor({
      runtimeKind:
        identity?.runtimeKind ?? modelControls.selectedModelSelection?.runtimeKind ?? null,
    }),
  });
  const { onSend, pendingSendItems, citationOwnerKey, commentOwnerKey } = pendingSend;
  const delivery = useMemo<AgentChatComposerModel["delivery"]>(
    () => ({
      ...send,
      messageQueue: hidesQueue ? null : send.messageQueue,
      onSend,
      pendingSendItems,
      citationOwnerKey: isReadOnly ? null : citationOwnerKey,
      commentOwnerKey: isReadOnly ? null : commentOwnerKey,
      composerPrediction,
    }),
    [
      citationOwnerKey,
      commentOwnerKey,
      composerPrediction,
      hidesQueue,
      isReadOnly,
      onSend,
      pendingSendItems,
      send,
    ],
  );
  return useMemo(
    () => ({
      displayedSessionKey,
      draftScope,
      promptInput: catalog,
      modelControls,
      activity: stableActivity,
      delivery,
    }),
    [catalog, delivery, displayedSessionKey, draftScope, modelControls, stableActivity],
  );
}
