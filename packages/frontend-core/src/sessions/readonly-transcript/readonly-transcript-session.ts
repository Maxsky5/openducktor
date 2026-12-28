import { settleImageGenerationMessages } from "../agent-orchestrator/support/image-generation-settlement";
import {
  projectSessionHistoryBackgroundQuestions,
  type AgentSessionHistoryMessage,
} from "@openducktor/core";
import { toAgentSessionIdentity } from "../../lib/agent-session-identity";
import { mergeHistoryMessages } from "../agent-orchestrator/support/history-message-merge";
import { createSessionMessagesState } from "../agent-orchestrator/support/messages";
import { historyToChatMessages } from "../agent-orchestrator/support/session-history-chat-messages";
import type {
  AgentChatMessage,
  AgentQuestionRequest,
  AgentSessionState,
  SessionHistoryPaginationState,
} from "../../types/agent-orchestrator";
import type { AgentChatTranscriptSession } from "../transcript/agent-chat-transcript.types";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import { hashText } from "../transcript/transcript-version";

type ReadonlyTranscriptSessionInput = AgentSessionTranscriptTarget & {
  history: AgentSessionHistoryMessage[];
  /** Pre-converted chat messages (for example when paged history preserves unchanged tail refs). */
  chatMessages?: AgentChatMessage[] | undefined;
  pendingQuestions?: AgentQuestionRequest[] | undefined;
  historyPagination?: SessionHistoryPaginationState | undefined;
};

// History messages are immutable once decoded; cache each message's hash so pagination ticks and
// earlier-page prepends avoid re-running JSON.stringify across the entire transcript.
const messageVersionHashes = new WeakMap<AgentSessionHistoryMessage, number>();

const messageVersionHash = (message: AgentSessionHistoryMessage): number => {
  const cached = messageVersionHashes.get(message);
  if (cached !== undefined) return cached;
  let hash = 0;
  hash = hashText(hash, message.messageId);
  hash = hashText(hash, message.role);
  hash = hashText(hash, message.timestamp);
  hash = hashText(hash, message.timestampIsApproximate ? "approximate" : "exact");
  hash = hashText(hash, message.text);
  hash = hashText(hash, JSON.stringify(message.parts));
  hash = hashText(
    hash,
    JSON.stringify(message.role === "system" ? (message.notice ?? null) : null),
  );
  messageVersionHashes.set(message, hash);
  return hash;
};

const transcriptHistoryVersion = (history: AgentSessionHistoryMessage[]): number => {
  let hash = history.length;
  for (const message of history) {
    hash = (Math.imul(hash, 31) + messageVersionHash(message)) | 0;
  }
  return hash;
};

export const createReadonlyTranscriptSession = ({
  runnerId,
  externalSessionId,
  runtimeKind,
  workingDirectory,
  history,
  chatMessages,
  pendingQuestions,
  historyPagination,
}: ReadonlyTranscriptSessionInput): AgentChatTranscriptSession => {
  const session: AgentChatTranscriptSession = {
    ...toAgentSessionIdentity({ runnerId, externalSessionId, runtimeKind, workingDirectory }),
    activityState: null,
    runtimeStatusMessage: null,
    pendingQuestions: pendingQuestions ?? projectSessionHistoryBackgroundQuestions(history),
    messages: createSessionMessagesState(
      externalSessionId,
      chatMessages ??
        historyToChatMessages(history, {
          role: null,
        }),
      transcriptHistoryVersion(history),
    ),
  };
  if (historyPagination) {
    session.historyPagination = historyPagination;
  }
  return session;
};

export const mergeReadonlyRuntimeHistory = (
  session: AgentSessionState,
  history: AgentSessionHistoryMessage[],
): AgentSessionState => {
  const historyMessages = historyToChatMessages(history, { role: null });
  const messages = settleImageGenerationMessages({
    ...session,
    messages: mergeHistoryMessages(
      session.externalSessionId,
      createSessionMessagesState(session.externalSessionId, historyMessages),
      session.messages,
    ),
  });
  return {
    ...session,
    startedAt: history[0]?.timestamp ?? session.startedAt,
    historyLoadState: "loaded",
    messages,
  };
};
