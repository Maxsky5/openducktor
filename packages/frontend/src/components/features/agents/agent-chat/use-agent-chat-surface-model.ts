import type { ChatSettings } from "@openducktor/contracts";
import type { AgentModelCatalog, AgentSessionTodoItem } from "@openducktor/core";
import { type RefObject, useLayoutEffect, useMemo, useRef } from "react";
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
import type { AgentChatComposerModel, AgentChatSurfaceModel } from "./agent-chat.types";
import type { AgentChatTranscriptPresentation } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript.types";
import { useAgentChatThreadModel } from "./use-agent-chat-thread-model";

const EMPTY_CONVERSATION_MESSAGES: readonly AgentChatMessage[] = [];

/** The composer reads the transcript above it, and a send scrolls the transcript to its end first. */
const connectToTranscript = (
  composer: AgentChatComposerModel,
  messagesRef: RefObject<readonly AgentChatMessage[]>,
  scrollToBottomOnSendRef: RefObject<(() => void) | null>,
): AgentChatComposerModel => ({
  ...composer,
  readConversationMessages: () => messagesRef.current,
  delivery: {
    ...composer.delivery,
    onSend: (draft, mode) => {
      scrollToBottomOnSendRef.current?.();
      return composer.delivery.onSend(draft, mode);
    },
  },
});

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
  composer?: AgentChatComposerModel;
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
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollToBottomOnSendRef = useRef<(() => void) | null>(null);
  const messagesRef = useRef<readonly AgentChatMessage[]>(
    transcript.session?.messages.items ?? EMPTY_CONVERSATION_MESSAGES,
  );
  useLayoutEffect(() => {
    messagesRef.current = transcript.session?.messages.items ?? EMPTY_CONVERSATION_MESSAGES;
  }, [transcript]);
  const composerModel = useMemo(
    () => composer && connectToTranscript(composer, messagesRef, scrollToBottomOnSendRef),
    [composer],
  );
  const threadModel = useAgentChatThreadModel({
    modelCatalog: modelCatalog ?? null,
    transcript,
    interactionEnabled,
    runtimePresentation,
    isSessionWorking,
    isStarting: composer?.activity.isStarting ?? false,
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
