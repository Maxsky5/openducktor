import type { ChatSettings } from "@openducktor/contracts";
import type { AgentModelCatalog, AgentSessionTodoItem } from "@openducktor/core";
import { type MutableRefObject, useLayoutEffect, useMemo, useRef } from "react";
import { isAgentSessionActivityWorking } from "@openducktor/frontend-core/lib/agent-session-activity-state";
import type {
  AgentApprovalRequest,
  AgentChatMessage,
  AgentQuestionRequest,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import type {
  AgentChatEmptyStateModel,
  AgentChatInterruptedTurnResumeModel,
  AgentChatRuntimePresentation,
} from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import type {
  PendingApprovalActions,
  PendingQuestionActions,
} from "@openducktor/frontend-core/sessions/readonly-transcript/use-runtime-transcript-interactions";
import type { AgentChatSurfaceModel } from "./agent-chat.types";
import type { AgentChatTranscriptPresentation } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript.types";
import {
  type AgentChatComposerConfig,
  invokeStopAgentSession,
  useAgentChatComposerModel,
} from "./use-agent-chat-composer-model";
import { useAgentChatLayout } from "./use-agent-chat-layout";
import { useAgentChatThreadModel } from "./use-agent-chat-thread-model";

export { invokeStopAgentSession };

const EMPTY_CONVERSATION_MESSAGES: readonly AgentChatMessage[] = [];

const createConversationMessagesReader = (
  messagesRef: MutableRefObject<readonly AgentChatMessage[]>,
): (() => readonly AgentChatMessage[]) => {
  return () => messagesRef.current;
};

type UseAgentChatSurfaceModelArgs = {
  modelCatalog?: AgentModelCatalog | null;
  transcript: AgentChatTranscriptPresentation;
  chatSettings: ChatSettings | null;
  sessionAuxiliaryError: string | null;
  interactionEnabled: boolean;
  runtimePresentation: AgentChatRuntimePresentation;
  emptyState: AgentChatEmptyStateModel | null;
  pendingApprovalRequests: readonly AgentApprovalRequest[];
  pendingQuestionRequests: readonly AgentQuestionRequest[];
  todos: readonly AgentSessionTodoItem[];
  sessionAccentColor?: string | undefined;
  pendingQuestions: PendingQuestionActions;
  approvals: PendingApprovalActions;
  interruptedTurnResume?: AgentChatInterruptedTurnResumeModel | undefined;
  composer?: AgentChatComposerConfig;
  subagentPendingApprovalCountBySessionKey?: Record<string, number>;
  subagentPendingQuestionCountBySessionKey?: Record<string, number>;
  onLoadEarlierHistory?: (() => void) | null | undefined;
};

export function useAgentChatSurfaceModel({
  modelCatalog,
  transcript,
  chatSettings,
  sessionAuxiliaryError,
  interactionEnabled,
  runtimePresentation,
  emptyState,
  pendingApprovalRequests,
  pendingQuestionRequests,
  todos,
  sessionAccentColor,
  pendingQuestions,
  approvals,
  interruptedTurnResume,
  composer,
  subagentPendingApprovalCountBySessionKey,
  subagentPendingQuestionCountBySessionKey,
  onLoadEarlierHistory,
}: UseAgentChatSurfaceModelArgs): AgentChatSurfaceModel {
  const isSessionWorking = isAgentSessionActivityWorking(transcript.session?.activityState);
  const { messagesContainerRef, composerFormRef, composerEditorRef, resizeComposerEditor } =
    useAgentChatLayout({
      displayedSessionKey: transcript.displayedSessionKey,
    });
  const scrollToBottomOnSendRef = useRef<(() => void) | null>(null);
  const messagesRef = useRef<readonly AgentChatMessage[]>(
    transcript.session?.messages.items ?? EMPTY_CONVERSATION_MESSAGES,
  );
  useLayoutEffect(() => {
    messagesRef.current = transcript.session?.messages.items ?? EMPTY_CONVERSATION_MESSAGES;
  }, [transcript]);
  const readConversationMessages = useMemo(() => createConversationMessagesReader(messagesRef), []);
  const hasComposer = composer !== undefined;
  const composerIsStarting = composer?.isStarting ?? false;
  const composerIsSending = composer?.isSending ?? false;
  const composerActivity = useMemo(
    () =>
      hasComposer
        ? {
            isStarting: composerIsStarting,
            isSending: composerIsSending,
          }
        : null,
    [composerIsSending, composerIsStarting, hasComposer],
  );

  const composerModel = useAgentChatComposerModel({
    composer,
    interactionEnabled,
    composerFormRef,
    composerEditorRef,
    resizeComposerEditor,
    scrollToBottomOnSendRef,
    readConversationMessages,
  });
  const threadModel = useAgentChatThreadModel({
    modelCatalog: modelCatalog ?? null,
    transcript,
    interactionEnabled,
    runtimePresentation,
    isSessionWorking,
    composerActivity,
    sessionAuxiliaryError,
    emptyState,
    pendingApprovalRequests,
    pendingQuestionRequests,
    todos,
    sessionAccentColor,
    pendingQuestions,
    approvals,
    interruptedTurnResume,
    subagentPendingApprovalCountBySessionKey,
    subagentPendingQuestionCountBySessionKey,
    onLoadEarlierHistory,
    messagesContainerRef,
    scrollToBottomOnSendRef,
  });

  return useMemo(() => {
    const surface: AgentChatSurfaceModel = { chatSettings, thread: threadModel };
    if (composerModel) {
      surface.composer = composerModel;
    }
    return surface;
  }, [chatSettings, composerModel, threadModel]);
}
