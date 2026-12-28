import { useMemo, useRef } from "react";
import type { AgentChatComposerConfig } from "@/components/features/agents/agent-chat/use-agent-chat-composer-model";
import type { AgentChatComposerModel } from "@/components/features/agents/agent-chat/agent-chat.types";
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
  useWorkspaceSessionCreateModelPicker,
  useWorkspaceSessionModelPicker,
} from "./use-workspace-session-model-picker";
import type { SessionPromptInput } from "@openducktor/frontend-core/sessions/composer/prompt-input/use-session-prompt-input";

type WorkspaceSessionComposerPicker = Pick<
  ReturnType<typeof useWorkspaceSessionModelPicker> &
    ReturnType<typeof useWorkspaceSessionCreateModelPicker>,
  | "selection"
  | "speed"
  | "selectedModelEntry"
  | "isLoading"
  | "supportsProfiles"
  | "agentProfileOptions"
  | "variantOptions"
  | "handleSelectAgentProfile"
  | "handleSelectVariant"
> & {
  modelPicker: AgentChatComposerConfig["modelPicker"];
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
  modelPicker: AgentChatComposerConfig["modelPicker"];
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

function buildComposerCatalogFields(
  picker: WorkspaceSessionComposerPicker,
  promptInput: Pick<
    SessionPromptInput,
    "support" | "slashCommands" | "skills" | "subagents" | "refreshCatalogIfStale" | "searchFiles"
  >,
) {
  const { support, slashCommands, skills, subagents, searchFiles, refreshCatalogIfStale } =
    promptInput;
  return {
    selectedModelSelection: picker.selection,
    speed: picker.speed,
    selectedModelDescriptor: picker.selectedModelEntry,
    isSelectionCatalogLoading: picker.isLoading,
    supportsProfiles: picker.supportsProfiles,
    supportsAttachments: support.supportsAttachments,
    supportsFileSearch: support.supportsFileSearch,
    supportsSkillReferences: support.supportsSkillReferences,
    supportsSubagentReferences: support.supportsSubagentReferences,
    ...slashCommands,
    ...skills,
    ...subagents,
    onCatalogMenuOpen: refreshCatalogIfStale,
    searchFiles,
    agentOptions: picker.agentProfileOptions,
    variantOptions: picker.variantOptions,
    onSelectAgent: picker.handleSelectAgentProfile,
    onSelectVariant: picker.handleSelectVariant,
    modelPicker: picker.modelPicker,
  };
}

const NOOP = (): void => {};

type NewDraftComposerInput = {
  displayedSessionKey: string;
  pullRequestSource: AgentChatComposerModel["pullRequestSource"];
  startup: { isStarting: boolean; showingTranscript: boolean; readOnlyReason: string | null };
  validation: Pick<WorkspaceSessionDraftValidation, "canSubmit" | "fieldErrors">;
  draftPersistence: AgentChatDraftPersistence;
  onSend: AgentChatComposerModel["onSend"];
  picker: WorkspaceSessionComposerPicker &
    Pick<ReturnType<typeof useWorkspaceSessionCreateModelPicker>, "runtimeKind">;
  promptInput: Pick<
    SessionPromptInput,
    "support" | "slashCommands" | "skills" | "subagents" | "refreshCatalogIfStale" | "searchFiles"
  >;
  sessionMentionScope: AgentChatComposerModel["sessionMentionScope"];
  /** The diff comments and the browser annotations that the first message sends. */
  pendingSend?: Pick<
    ReturnType<typeof usePendingSendContext>,
    "pendingSendItems" | "commentOwnerKey"
  >;
};

/**
 * The composer of a new session draft before its session exists. The first send starts the
 * session, and the composer stays read-only while the session starts.
 */
export function useNewDraftComposerModel({
  displayedSessionKey,
  pullRequestSource,
  startup,
  validation,
  draftPersistence,
  onSend,
  picker,
  promptInput,
  sessionMentionScope,
  pendingSend,
}: NewDraftComposerInput): AgentChatComposerModel {
  const pendingSendItems = pendingSend?.pendingSendItems;
  const commentOwnerKey = pendingSend?.commentOwnerKey ?? null;
  const carriesPendingItems = pendingSend !== undefined;
  const composerFormRef = useRef<HTMLFormElement | null>(null);
  const composerEditorRef = useRef<HTMLDivElement | null>(null);
  const scrollToBottomOnSendRef = useRef<(() => void) | null>(null);
  const { isStarting, showingTranscript, readOnlyReason } = startup;
  const { canSubmit } = validation;
  const composerError = validation.fieldErrors.composer;
  const {
    selection,
    speed,
    selectedModelEntry,
    isLoading,
    supportsProfiles,
    agentProfileOptions,
    variantOptions,
    handleSelectAgentProfile,
    handleSelectVariant,
    modelPicker,
    runtimeKind,
  } = picker;
  const { support, slashCommands, skills, subagents, refreshCatalogIfStale, searchFiles } =
    promptInput;

  return useMemo<AgentChatComposerModel>(
    () => ({
      pullRequestSource,
      displayedSessionKey,
      isInteractionEnabled: !isStarting,
      isReadOnly: showingTranscript,
      // A new-session draft has no transcript, so it takes no citations.
      citationOwnerKey: null,
      commentOwnerKey: showingTranscript ? null : commentOwnerKey,
      ...(pendingSendItems && { pendingSendItems }),
      canSend: !showingTranscript && canSubmit,
      readOnlyReason,
      externalSendBlockedReason: showingTranscript ? null : composerError,
      draftScope: { key: draftPersistence.targetKey, persistence: draftPersistence },
      // Pending items join only a regular message, so a typed `/goal` becomes the command before
      // them. Without them, the draft validation and the launch handle it.
      typedGoalIsCommand: carriesPendingItems,
      onSend,
      isSending: isStarting,
      isStarting,
      isSessionWorking: false,
      isWaitingInput: false,
      waitingInputPlaceholder: null,
      steerBlockedReason: null,
      runningTurnModel: null,
      messageQueue: null,
      goalRow: null,
      goalRowScope: null,
      backgroundTasks: null,
      ...buildComposerCatalogFields(
        {
          selection,
          speed,
          selectedModelEntry,
          isLoading,
          supportsProfiles,
          agentProfileOptions,
          variantOptions,
          handleSelectAgentProfile,
          handleSelectVariant,
          modelPicker,
        },
        { support, slashCommands, skills, subagents, refreshCatalogIfStale, searchFiles },
      ),
      supportsAttachments: !runtimeKind || support.supportsAttachments,
      sessionMentionScope,
      accentColor: resolveAgentSessionAccentColor({ runtimeKind }),
      contextUsage: null,
      canStopSession: false,
      onStopSession: NOOP,
      isResumingSession: false,
      composerFormRef,
      composerEditorRef,
      onComposerEditorInput: NOOP,
      scrollToBottomOnSendRef,
    }),
    [
      agentProfileOptions,
      canSubmit,
      carriesPendingItems,
      commentOwnerKey,
      composerError,
      displayedSessionKey,
      draftPersistence,
      handleSelectAgentProfile,
      handleSelectVariant,
      isLoading,
      isStarting,
      modelPicker,
      onSend,
      pendingSendItems,
      pullRequestSource,
      readOnlyReason,
      refreshCatalogIfStale,
      runtimeKind,
      searchFiles,
      selectedModelEntry,
      selection,
      sessionMentionScope,
      showingTranscript,
      skills,
      slashCommands,
      speed,
      subagents,
      support,
      supportsProfiles,
      variantOptions,
    ],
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
  goalRow: AgentChatComposerConfig["goalRow"];
  goalRowScope: AgentChatComposerConfig["goalRowScope"];
  backgroundTasks: AgentChatComposerConfig["backgroundTasks"];
  pendingSend: ReturnType<typeof usePendingSendContext>;
  draftPersistence: ReturnType<typeof createWorkspaceSessionChatDraftPersistence>;
  picker: Omit<ReturnType<typeof useWorkspaceSessionModelPicker>, "modelPicker">;
  modelPicker: AgentChatComposerConfig["modelPicker"];
  promptInput: SessionPromptInput;
  contextUsage: ReturnType<typeof useSelectedSessionContextUsage>;
  stopSession: AgentOperationsContextValue["stopAgentSession"];
  pullRequestSource: AgentChatComposerConfig["pullRequestSource"];
  sessionMentionScope: AgentChatComposerConfig["sessionMentionScope"];
  composerPrediction: AgentChatComposerConfig["composerPrediction"];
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
}: WorkspaceSessionComposerInput): AgentChatComposerConfig {
  const { sessionKey, isWorking, foregroundTurnActive, canStopSession } = state;
  const isWaitingInput = isAgentSessionBlockedOnInput(state);
  const waitingInputPlaceholder = getAgentSessionWaitingInputPlaceholder(state);
  const isReadOnly = isStartupPending || state.isReadOnly;
  const readOnlyReason = isStartupPending ? "Starting session..." : state.readOnlyReason;
  const isStarting = isStartupPending || (identity === null && actions.isStarting);
  const { isResumingSession } = actions;
  const { onSend, pendingSendItems, citationOwnerKey, commentOwnerKey } = pendingSend;
  const {
    selection,
    speed,
    selectedModelEntry,
    isLoading,
    supportsProfiles,
    agentProfileOptions,
    variantOptions,
    handleSelectAgentProfile,
    handleSelectVariant,
  } = picker;
  const { support, slashCommands, skills, subagents, refreshCatalogIfStale, searchFiles } =
    promptInput;
  return useMemo(
    () => ({
      ...delivery,
      messageQueue: archived || identity === null ? null : delivery.messageQueue,
      goalRow,
      goalRowScope,
      backgroundTasks,
      displayedSessionKey: sessionKey,
      selectedSession: identity,
      isSessionWorking: isWorking,
      foregroundTurnActive,
      isWaitingInput,
      waitingInputPlaceholder,
      canStopSession,
      stopAgentSession: stopSession,
      isResumingSession,
      isReadOnly,
      readOnlyReason,
      draftScope: { key: draftPersistence.targetKey, persistence: draftPersistence },
      onSend,
      pendingSendItems,
      citationOwnerKey,
      commentOwnerKey,
      isStarting,
      contextUsage,
      pullRequestSource,
      sessionMentionScope,
      composerPrediction: archived ? null : composerPrediction,
      ...buildComposerCatalogFields(
        {
          selection,
          speed,
          selectedModelEntry,
          isLoading,
          supportsProfiles,
          agentProfileOptions,
          variantOptions,
          handleSelectAgentProfile,
          handleSelectVariant,
          modelPicker,
        },
        { support, slashCommands, skills, subagents, refreshCatalogIfStale, searchFiles },
      ),
    }),
    [
      agentProfileOptions,
      archived,
      backgroundTasks,
      canStopSession,
      citationOwnerKey,
      commentOwnerKey,
      composerPrediction,
      contextUsage,
      delivery,
      draftPersistence,
      foregroundTurnActive,
      goalRow,
      goalRowScope,
      handleSelectAgentProfile,
      handleSelectVariant,
      identity,
      isLoading,
      isReadOnly,
      isResumingSession,
      isStarting,
      isWaitingInput,
      isWorking,
      modelPicker,
      onSend,
      pendingSendItems,
      pullRequestSource,
      readOnlyReason,
      refreshCatalogIfStale,
      searchFiles,
      selectedModelEntry,
      selection,
      sessionKey,
      sessionMentionScope,
      skills,
      slashCommands,
      speed,
      stopSession,
      subagents,
      support,
      supportsProfiles,
      variantOptions,
      waitingInputPlaceholder,
    ],
  );
}
