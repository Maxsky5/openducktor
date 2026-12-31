import type { AgentChatSendResult } from "@openducktor/frontend-core/sessions/send/agent-chat-send-result";
import type {
  AgentFileSearchResult,
  AgentModelCatalog,
  AgentModelSelection,
} from "@openducktor/core";
import { type MutableRefObject, type RefObject, useMemo } from "react";
import type { ComboboxOption } from "@/components/ui/combobox";
import type {
  AgentChatMessage,
  AgentSessionIdentity,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentMessageSubmitMode } from "@openducktor/contracts";
import type { AgentChatComposerModel } from "./agent-chat.types";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { useStableCallback } from "@/lib/use-stable-callback";
import { resolveAgentSessionAccentColor } from "../agent-accent-color";
import type { AgentChatDraftScope } from "@openducktor/frontend-core/sessions/send/agent-chat-draft-scope";

export type AgentChatComposerConfig = {
  handoff?: AgentChatComposerModel["handoff"];
  displayedSessionKey: string | null;
  selectedSession: AgentSessionIdentity | null;
  isSessionWorking: boolean;
  foregroundTurnActive?: boolean | undefined;
  isWaitingInput: boolean;
  waitingInputPlaceholder: string | null;
  canStopSession: boolean;
  stopAgentSession: (session: AgentSessionIdentity) => Promise<void>;
  isResumingSession: boolean;
  isReadOnly: boolean;
  canSend?: boolean;
  readOnlyReason: string | null;
  pendingSendItems?: AgentChatComposerModel["pendingSendItems"];
  citationOwnerKey?: AgentChatComposerModel["citationOwnerKey"];
  commentOwnerKey?: AgentChatComposerModel["commentOwnerKey"];
  draftScope: AgentChatDraftScope;
  typedGoalIsCommand: boolean;
  onSend: AgentChatComposerModel["onSend"];
  steerBlockedReason: string | null;
  runningTurnModel: AgentChatComposerModel["runningTurnModel"];
  messageQueue: AgentChatComposerModel["messageQueue"];
  goalRow: AgentChatComposerModel["goalRow"];
  goalRowScope: AgentChatComposerModel["goalRowScope"];
  backgroundTasks: AgentChatComposerModel["backgroundTasks"];
  isStarting: boolean;
  startsFirstMessage?: AgentChatComposerModel["startsFirstMessage"];
  contextUsage: {
    totalTokens: number;
    contextWindow: number;
    outputLimit?: number;
  } | null;
  selectedModelSelection: AgentModelSelection | null;
  speed: AgentChatComposerModel["speed"];
  selectedModelDescriptor?: AgentModelCatalog["models"][number] | null | undefined;
  supportsAttachments: boolean;
  supportsSlashCommands: boolean;
  supportsFileSearch: boolean;
  supportsSkillReferences: boolean;
  supportsSubagentReferences: boolean;
  slashCommands: AgentChatComposerModel["slashCommands"];
  slashCommandsError: string | null;
  isSlashCommandsLoading: boolean;
  isMcpPromptsLoading: boolean;
  retrySlashCommands: (() => void) | null;
  skills: AgentChatComposerModel["skills"];
  skillsError: string | null;
  isSkillsLoading: boolean;
  retrySkills: (() => void) | null;
  subagents: AgentChatComposerModel["subagents"];
  subagentsError: string | null;
  isSubagentsLoading: boolean;
  retrySubagents: (() => void) | null;
  onCatalogMenuOpen: () => void;
  searchFiles: (query: string) => Promise<AgentFileSearchResult[]>;
  pullRequestSource: AgentChatComposerModel["pullRequestSource"];
  sessionMentionScope: AgentChatComposerModel["sessionMentionScope"];
  agentOptions: ComboboxOption[];
  modelPicker: AgentChatComposerModel["modelPicker"];
  variantOptions: ComboboxOption[];
  onSelectAgent: (agent: string) => void;
  onSelectVariant: (variant: string) => void;
  composerPrediction?: AgentChatComposerModel["composerPrediction"];
};

type UseAgentChatComposerModelArgs = {
  composer: AgentChatComposerConfig | undefined;
  interactionEnabled: boolean;
  composerFormRef: RefObject<HTMLFormElement | null>;
  composerEditorRef: RefObject<HTMLDivElement | null>;
  resizeComposerEditor: () => void;
  scrollToBottomOnSendRef: MutableRefObject<(() => void) | null>;
  readConversationMessages?: () => readonly AgentChatMessage[];
};

export function useAgentChatComposerModel({
  composer,
  interactionEnabled,
  composerFormRef,
  composerEditorRef,
  resizeComposerEditor,
  scrollToBottomOnSendRef,
  readConversationMessages,
}: UseAgentChatComposerModelArgs): AgentChatComposerModel | undefined {
  // The composer keeps these callbacks through each update of its session.
  const onSend = useStableCallback(
    async (
      draft: AgentChatComposerDraft,
      mode: AgentMessageSubmitMode,
    ): Promise<AgentChatSendResult> => {
      if (!composer) return false;
      scrollToBottomOnSendRef.current?.();
      return composer.onSend(draft, mode);
    },
  );
  const onStopSession = useStableCallback((): void => {
    if (!composer?.selectedSession) return;
    // The stop operation shows its own error.
    void composer.stopAgentSession(composer.selectedSession).catch(() => undefined);
  });
  return useMemo(() => {
    if (!composer) {
      return undefined;
    }

    const model: AgentChatComposerModel = {
      handoff: composer.handoff,
      displayedSessionKey: composer.displayedSessionKey,
      // The composer of a session that starts takes text before the session can answer.
      isInteractionEnabled: interactionEnabled || composer.isStarting,
      isReadOnly: composer.isReadOnly,
      canSend: composer.canSend ?? true,
      readOnlyReason: composer.readOnlyReason,
      citationOwnerKey: composer.isReadOnly ? null : (composer.citationOwnerKey ?? null),
      commentOwnerKey: composer.isReadOnly ? null : (composer.commentOwnerKey ?? null),
      draftScope: composer.draftScope,
      typedGoalIsCommand: composer.typedGoalIsCommand,
      onSend,
      steerBlockedReason: composer.steerBlockedReason,
      runningTurnModel: composer.runningTurnModel,
      messageQueue: composer.messageQueue,
      goalRow: composer.goalRow,
      goalRowScope: composer.goalRowScope,
      backgroundTasks: composer.backgroundTasks,
      isStarting: composer.isStarting,
      startsFirstMessage: composer.startsFirstMessage ?? false,
      isSessionWorking: composer.isSessionWorking,
      foregroundTurnActive: composer.foregroundTurnActive,
      isWaitingInput: composer.isWaitingInput,
      waitingInputPlaceholder: composer.waitingInputPlaceholder,
      selectedModelSelection: composer.selectedModelSelection,
      speed: composer.speed,
      supportsAttachments: composer.supportsAttachments,
      supportsSlashCommands: composer.supportsSlashCommands,
      supportsFileSearch: composer.supportsFileSearch,
      supportsSkillReferences: composer.supportsSkillReferences,
      supportsSubagentReferences: composer.supportsSubagentReferences,
      slashCommands: composer.slashCommands,
      slashCommandsError: composer.slashCommandsError,
      isSlashCommandsLoading: composer.isSlashCommandsLoading,
      isMcpPromptsLoading: composer.isMcpPromptsLoading,
      retrySlashCommands: composer.retrySlashCommands,
      skills: composer.skills,
      skillsError: composer.skillsError,
      isSkillsLoading: composer.isSkillsLoading,
      retrySkills: composer.retrySkills,
      subagents: composer.subagents,
      subagentsError: composer.subagentsError,
      isSubagentsLoading: composer.isSubagentsLoading,
      retrySubagents: composer.retrySubagents,
      onCatalogMenuOpen: composer.onCatalogMenuOpen,
      searchFiles: composer.searchFiles,
      pullRequestSource: composer.pullRequestSource,
      sessionMentionScope: composer.sessionMentionScope,
      agentOptions: composer.agentOptions,
      modelPicker: composer.modelPicker,
      variantOptions: composer.variantOptions,
      onSelectAgent: composer.onSelectAgent,
      onSelectVariant: composer.onSelectVariant,
      accentColor: resolveAgentSessionAccentColor({
        runtimeKind:
          composer.selectedSession?.runtimeKind ??
          composer.selectedModelSelection?.runtimeKind ??
          null,
      }),
      contextUsage: composer.contextUsage,
      canStopSession: composer.canStopSession,
      onStopSession,
      isResumingSession: composer.isResumingSession,
      composerFormRef,
      composerEditorRef,
      onComposerEditorInput: resizeComposerEditor,
      scrollToBottomOnSendRef,
    };
    if (composer.pendingSendItems) {
      model.pendingSendItems = composer.pendingSendItems;
    }
    if (composer.selectedModelDescriptor !== undefined) {
      model.selectedModelDescriptor = composer.selectedModelDescriptor;
    }
    if (readConversationMessages) {
      model.readConversationMessages = readConversationMessages;
    }
    if (composer.composerPrediction) {
      model.composerPrediction = composer.composerPrediction;
    }
    return model;
  }, [
    composer,
    onSend,
    onStopSession,
    interactionEnabled,
    composerEditorRef,
    composerFormRef,
    resizeComposerEditor,
    scrollToBottomOnSendRef,
    readConversationMessages,
  ]);
}
