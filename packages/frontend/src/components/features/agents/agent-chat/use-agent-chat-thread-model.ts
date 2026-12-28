import type { AgentModelCatalog, AgentSessionTodoItem } from "@openducktor/core";
import { type MutableRefObject, type RefObject, useCallback, useMemo, useState } from "react";
import type {
  AgentApprovalRequest,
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
import type { AgentChatThreadModel } from "./agent-chat.types";
import type { AgentChatTranscriptPresentation } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript.types";

type UseAgentChatThreadModelArgs = {
  modelCatalog: AgentModelCatalog | null;
  transcript: AgentChatTranscriptPresentation;
  interactionEnabled: boolean;
  runtimePresentation: AgentChatRuntimePresentation;
  isSessionWorking: boolean;
  isStarting: boolean;
  isSending: boolean;
  sessionAuxiliaryError: string | null;
  emptyState: AgentChatEmptyStateModel | null;
  pendingApprovalRequests: readonly AgentApprovalRequest[];
  pendingQuestionRequests: readonly AgentQuestionRequest[];
  todos: readonly AgentSessionTodoItem[];
  sessionAccentColor?: string | undefined;
  pendingQuestions: PendingQuestionActions;
  approvals: PendingApprovalActions;
  interruptedTurnResume?: AgentChatInterruptedTurnResumeModel | undefined;
  subagentPendingApprovalCountBySessionKey: Record<string, number> | undefined;
  subagentPendingQuestionCountBySessionKey: Record<string, number> | undefined;
  onLoadEarlierHistory?: (() => void) | null | undefined;
  messagesContainerRef: RefObject<HTMLDivElement | null>;
  scrollToBottomOnSendRef: MutableRefObject<(() => void) | null>;
};

export function useAgentChatThreadModel({
  modelCatalog,
  transcript,
  interactionEnabled,
  runtimePresentation,
  isSessionWorking,
  isStarting,
  isSending,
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
}: UseAgentChatThreadModelArgs): AgentChatThreadModel {
  const { displayedSessionKey } = transcript;
  const [todoPanelCollapsedBySessionKey, setTodoPanelCollapsedBySessionKey] = useState<
    Record<string, boolean>
  >({});
  const activeTodoPanelCollapsed = displayedSessionKey
    ? (todoPanelCollapsedBySessionKey[displayedSessionKey] ?? true)
    : true;

  const handleToggleTodoPanel = useCallback((): void => {
    if (!displayedSessionKey) {
      return;
    }
    setTodoPanelCollapsedBySessionKey((current) => ({
      ...current,
      [displayedSessionKey]: !(current[displayedSessionKey] ?? true),
    }));
  }, [displayedSessionKey]);

  const canSubmitQuestionAnswers = interactionEnabled && pendingQuestions.canSubmit;
  const canReplyToApprovalRequests = interactionEnabled && approvals.canReply;

  return useMemo(
    () => ({
      modelCatalog,
      transcript,
      runtimePresentation,
      isSessionWorking,
      isInteractionEnabled: interactionEnabled,
      emptyState,
      isStarting,
      isSending,
      pendingApprovalRequests,
      pendingQuestionRequests,
      subagentPendingApprovalCountBySessionKey,
      subagentPendingQuestionCountBySessionKey,
      todos,
      sessionAccentColor,
      canSubmitQuestionAnswers,
      isSubmittingQuestionByRequestId: pendingQuestions.isSubmittingByRequestId,
      onSubmitQuestionAnswers: pendingQuestions.onSubmit,
      canReplyToApprovals: canReplyToApprovalRequests,
      isSubmittingApprovalByRequestId: approvals.isSubmittingByRequestId,
      approvalReplyErrorByRequestId: approvals.errorByRequestId,
      onReplyApproval: approvals.onReply,
      interruptedTurnResume,
      sessionAuxiliaryError,
      todoPanelCollapsed: activeTodoPanelCollapsed,
      onToggleTodoPanel: handleToggleTodoPanel,
      onLoadEarlierHistory,
      messagesContainerRef,
      scrollToBottomOnSendRef,
    }),
    [
      activeTodoPanelCollapsed,
      approvals,
      canReplyToApprovalRequests,
      canSubmitQuestionAnswers,
      emptyState,
      handleToggleTodoPanel,
      interactionEnabled,
      interruptedTurnResume,
      isSending,
      isSessionWorking,
      isStarting,
      messagesContainerRef,
      modelCatalog,
      onLoadEarlierHistory,
      pendingApprovalRequests,
      pendingQuestionRequests,
      pendingQuestions,
      runtimePresentation,
      scrollToBottomOnSendRef,
      sessionAccentColor,
      todos,
      sessionAuxiliaryError,
      subagentPendingApprovalCountBySessionKey,
      subagentPendingQuestionCountBySessionKey,
      transcript,
    ],
  );
}
