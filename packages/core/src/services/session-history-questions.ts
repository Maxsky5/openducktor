import type { AgentSessionHistoryMessage, AgentSessionHistoryPage } from "@openducktor/contracts";

type HistoryPendingQuestion = NonNullable<AgentSessionHistoryPage["pendingQuestions"]>[number];

/**
 * Projects unresolved background question requests from a chronological session history.
 * Used both on the host (for paginated tail reads) and on clients (for full history reads).
 */
export const projectSessionHistoryBackgroundQuestions = (
  history: readonly AgentSessionHistoryMessage[],
): HistoryPendingQuestion[] => {
  const pending = new Map<string, HistoryPendingQuestion>();
  for (const message of history) {
    if (message.role === "assistant" && message.questionRequest) {
      pending.set(message.questionRequest.requestId, message.questionRequest);
      continue;
    }
    if (message.role !== "user") continue;
    const handledRequestIds = message.resolvedQuestionRequestIds ?? [...pending.keys()];
    for (const requestId of handledRequestIds) {
      pending.delete(requestId);
    }
  }
  return [...pending.values()];
};
