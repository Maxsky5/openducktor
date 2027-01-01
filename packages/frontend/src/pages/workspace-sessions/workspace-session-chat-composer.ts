import { useMemo } from "react";
import { useSessionComposerModel } from "@/components/features/agents/agent-chat/use-session-composer-model";
import type {
  AgentChatComposerModel,
  ComposerDelivery,
  ComposerActivity,
  ComposerModelControls,
} from "@/components/features/agents/agent-chat/agent-chat.types";
import { resolveAgentSessionAccentColor } from "@/components/features/agents/agent-accent-color";
import type { AgentChatDraftPersistence } from "@openducktor/frontend-core/sessions/send/agent-chat-draft-scope";
import type { WorkspaceSessionDraftValidation } from "@openducktor/frontend-core/workspace-sessions/create/workspace-session-draft-validation";
import { useAgentChatSend } from "@openducktor/frontend-core/sessions/send/use-agent-chat-send";
import { usePendingSendContext } from "@/features/agent-chat-composer/use-pending-send-context";
import { documentVisibility } from "@/features/session-navigation/document-visibility";
import { useHandoffModelPicker } from "@/components/features/agents/agent-chat/use-handoff-model-picker";
import type { useRuntimeHandoff } from "@openducktor/frontend-core/sessions/send/runtime-handoff";
import type { WorkspaceRef, WorkspaceSession } from "@openducktor/contracts";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import type { useSelectedSessionContextUsage } from "@openducktor/frontend-core/sessions/composer/context-usage/use-selected-session-context-usage";
import {
  getAgentSessionWaitingInputPlaceholder,
  isAgentSessionBlockedOnInput,
} from "@openducktor/frontend-core/lib/agent-session-waiting-input";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentOperationsContextValue } from "@/types/state-slices";
import type { projectWorkspaceSessionChatState } from "@openducktor/frontend-core/workspace-sessions/chat/workspace-session-chat-state";
import type { createWorkspaceSessionChatDraftPersistence } from "@openducktor/frontend-core/sessions/composer/workspace-session-chat-draft";
import type { useWorkspaceSessionChatActions } from "./use-workspace-session-chat-actions";
import type {
  useCreateModelPickerProps,
  useWorkspaceSessionModelPicker,
} from "./use-workspace-session-model-picker";
import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import type { ComposerCatalog } from "@/components/features/agents/agent-chat/composer-editor/composer-catalog";
import type { SessionPromptInput } from "@openducktor/frontend-core/sessions/composer/prompt-input/use-session-prompt-input";

type WorkspaceSessionComposerPicker = Pick<
  ReturnType<typeof useWorkspaceSessionModelPicker> & ReturnType<typeof useCreateModelPickerProps>,
  | "selection"
  | "speed"
  | "selectedModelEntry"
  | "agentProfileOptions"
  | "variantOptions"
  | "handleSelectAgentProfile"
  | "handleSelectVariant"
> & {
  modelPicker: ComposerModelControls["modelPicker"];
};

export function useWorkspaceSessionChatDelivery({
  workspace,
  checkout,
  record,
  modelPicker,
  handoff,
  send,
}: {
  workspace: WorkspaceRef;
  /** The checkout of the workspace of the session. */
  checkout: WorkspaceCheckoutRef | null;
  record: WorkspaceSession;
  modelPicker: ComposerModelControls["modelPicker"];
  handoff: ReturnType<typeof useRuntimeHandoff>;
  send: Omit<Parameters<typeof useAgentChatSend>[0], "handoff">;
}) {
  const owner = useMemo(
    () => ({
      kind: "workspace_session" as const,
      workspaceId: workspace.workspaceId,
      sessionId: record.id,
    }),
    [record.id, workspace.workspaceId],
  );
  const citationOwner = useMemo(
    () => ({ workspaceId: workspace.workspaceId, workspaceSessionId: record.id }),
    [record.id, workspace.workspaceId],
  );
  const handoffModelPicker = useHandoffModelPicker(modelPicker, handoff, checkout);
  const messageDelivery = useAgentChatSend({ ...send, handoff });
  const pendingSendContext = usePendingSendContext({
    owner,
    citationOwner,
    workingDirectory: record.executionTarget.workingDirectory,
    onSend: messageDelivery.onSend,
    visibility: documentVisibility,
  });
  return { messageDelivery, handoffModelPicker, pendingSendContext };
}

/** The model controls of both composers, from the picker of the chat. */
function useModelControls({
  selection,
  speed,
  selectedModelEntry,
  agentProfileOptions,
  variantOptions,
  handleSelectAgentProfile,
  handleSelectVariant,
  modelPicker,
}: WorkspaceSessionComposerPicker): ComposerModelControls {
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

const NOOP = (): void => {};

type NewDraftComposerInput = {
  displayedSessionKey: string;
  pullRequestSource: ComposerCatalog["pullRequestSource"];
  startup: { isStarting: boolean; showingTranscript: boolean; readOnlyReason: string | null };
  validation: Pick<WorkspaceSessionDraftValidation, "canSubmit" | "fieldErrors">;
  draftPersistence: AgentChatDraftPersistence;
  /** The draft of the session that starts. It takes the text that the user writes meanwhile. */
  nextPersistence: AgentChatDraftPersistence;
  onSend: ComposerDelivery["onSend"];
  picker: WorkspaceSessionComposerPicker &
    Pick<ReturnType<typeof useCreateModelPickerProps>, "runtimeKind">;
  promptInput: SessionPromptInput;
  sessionMentionScope: ComposerCatalog["sessionMentionScope"];
  /** The diff comments and the browser annotations that the first message sends. */
  pendingSend?: Pick<
    ReturnType<typeof usePendingSendContext>,
    "pendingSendItems" | "commentOwnerKey"
  >;
};

/**
 * The composer of a new session draft before its session exists. The first send starts the
 * session. The composer then writes the next message, and a failed start makes it read-only until
 * the user picks a recovery action.
 */
export function useNewDraftComposerModel({
  displayedSessionKey,
  pullRequestSource,
  startup,
  validation,
  draftPersistence,
  nextPersistence,
  onSend,
  picker,
  promptInput,
  sessionMentionScope,
  pendingSend,
}: NewDraftComposerInput): AgentChatComposerModel {
  const { isStarting, showingTranscript, readOnlyReason } = startup;
  const { canSubmit } = validation;
  const composerError = validation.fieldErrors.composer ?? null;
  const { runtimeKind } = picker;
  const modelControls = useModelControls(picker);
  const catalog = useMemo<ComposerCatalog>(
    () => ({
      ...promptInput,
      // A draft without a runtime takes files until the user picks one.
      support: runtimeKind
        ? promptInput.support
        : { ...promptInput.support, supportsAttachments: true },
      pullRequestSource,
      sessionMentionScope,
    }),
    [promptInput, pullRequestSource, runtimeKind, sessionMentionScope],
  );
  const activity = useMemo<ComposerActivity>(
    () => ({
      isInteractionEnabled: true,
      isReadOnly: showingTranscript && !isStarting,
      readOnlyReason,
      isStarting,
      startsFirstMessage: isStarting,
      isSessionWorking: false,
      isWaitingInput: false,
      isResumingSession: false,
      canStopSession: false,
      onStopSession: NOOP,
      goalRow: null,
      goalRowScope: null,
      backgroundTasks: null,
      contextUsage: null,
      accentColor: resolveAgentSessionAccentColor({ runtimeKind }),
    }),
    [isStarting, readOnlyReason, runtimeKind, showingTranscript],
  );
  const delivery = useMemo<ComposerDelivery>(
    () => ({
      messageQueue: null,
      steerBlockedReason: null,
      runningTurnModel: null,
      canSend: !showingTranscript && canSubmit,
      // Pending items join only a regular message, so a typed `/goal` becomes the command before
      // them. Without them, the draft validation and the launch handle it.
      typedGoalIsCommand: pendingSend !== undefined,
      onSend,
      externalSendBlockedReason: showingTranscript ? null : composerError,
      pendingSendItems: pendingSend?.pendingSendItems,
      // A new-session draft has no transcript, so it takes no citations.
      citationOwnerKey: null,
      commentOwnerKey: showingTranscript ? null : (pendingSend?.commentOwnerKey ?? null),
    }),
    [canSubmit, composerError, onSend, pendingSend, showingTranscript],
  );
  const persistence = isStarting ? nextPersistence : draftPersistence;
  return useMemo(
    () => ({
      displayedSessionKey,
      draftScope: { key: persistence.targetKey, persistence },
      promptInput: catalog,
      modelControls,
      activity,
      delivery,
    }),
    [activity, catalog, delivery, displayedSessionKey, modelControls, persistence],
  );
}

type WorkspaceSessionComposerInput = {
  state: Pick<
    ReturnType<typeof projectWorkspaceSessionChatState>,
    | "sessionKey"
    | "isWorking"
    | "foregroundTurnActive"
    | "canStopSession"
    | "isReadOnly"
    | "readOnlyReason"
    | "pendingApprovals"
    | "pendingQuestions"
  >;
  identity: AgentSessionIdentity | null;
  isStartupPending: boolean;
  archived?: boolean;
  actions: Pick<
    ReturnType<typeof useWorkspaceSessionChatActions>,
    "isStarting" | "isResumingSession"
  >;
  delivery: ReturnType<typeof useAgentChatSend>;
  goalRow: ComposerActivity["goalRow"];
  goalRowScope: ComposerActivity["goalRowScope"];
  backgroundTasks: ComposerActivity["backgroundTasks"];
  pendingSend: ReturnType<typeof usePendingSendContext>;
  draftPersistence: ReturnType<typeof createWorkspaceSessionChatDraftPersistence>;
  picker: Omit<ReturnType<typeof useWorkspaceSessionModelPicker>, "modelPicker">;
  modelPicker: ComposerModelControls["modelPicker"];
  promptInput: SessionPromptInput;
  contextUsage: ReturnType<typeof useSelectedSessionContextUsage>;
  stopSession: AgentOperationsContextValue["stopAgentSession"];
  pullRequestSource: ComposerCatalog["pullRequestSource"];
  sessionMentionScope: ComposerCatalog["sessionMentionScope"];
  composerPrediction: ComposerPredictionModel | null;
  /** The chat can talk to its session now. */
  canInteract: boolean;
};

/**
 * The composer of a workspace chat. It changes only with the values that the composer shows, so
 * a streamed message does not render the composer again.
 */
export function useWorkspaceSessionComposer({
  state,
  identity,
  isStartupPending,
  archived,
  actions,
  delivery,
  goalRow,
  goalRowScope,
  backgroundTasks,
  pendingSend,
  draftPersistence,
  picker,
  modelPicker,
  promptInput,
  contextUsage,
  stopSession,
  pullRequestSource,
  sessionMentionScope,
  composerPrediction,
  canInteract,
}: WorkspaceSessionComposerInput): AgentChatComposerModel {
  const isArchived = archived === true;
  const draftScope = useMemo(
    () => ({ key: draftPersistence.targetKey, persistence: draftPersistence }),
    [draftPersistence],
  );
  const modelControls = useModelControls({ ...picker, modelPicker });
  return useSessionComposerModel({
    displayedSessionKey: state.sessionKey,
    draftScope,
    identity,
    stopSession,
    modelControls,
    promptInput,
    pullRequestSource,
    sessionMentionScope,
    send: delivery,
    hidesQueue: isArchived || identity === null,
    pendingSend,
    composerPrediction: isArchived ? null : composerPrediction,
    activity: {
      isInteractionEnabled: canInteract,
      // The user can write the next message while the session starts. Only Send waits.
      isReadOnly: !isStartupPending && state.isReadOnly,
      readOnlyReason: state.readOnlyReason,
      isStarting: isStartupPending || (identity === null && actions.isStarting),
      startsFirstMessage: isStartupPending,
      isSessionWorking: state.isWorking,
      foregroundTurnActive: state.foregroundTurnActive,
      isWaitingInput: isAgentSessionBlockedOnInput(state),
      waitingInputPlaceholder: getAgentSessionWaitingInputPlaceholder(state),
      isResumingSession: actions.isResumingSession,
      canStopSession: state.canStopSession,
      goalRow,
      goalRowScope,
      backgroundTasks,
      contextUsage,
    },
  });
}
