import type { AgentSessionHistoryMessage } from "@openducktor/core";
import type { MutableAssistantHistoryMessage } from "./claude-agent-sdk-history-assistant";
import { hasFinalStopStep } from "./claude-agent-sdk-history-support";

export const readClaudeHistoryAssistantTracking = (
  history: readonly AgentSessionHistoryMessage[],
) => {
  let lastAssistantMessage: MutableAssistantHistoryMessage | null = null;
  let lastAssistantTextMessage: MutableAssistantHistoryMessage | null = null;
  let lastFinalAssistantMessage: MutableAssistantHistoryMessage | null = null;
  for (const message of history) {
    if (message.role !== "assistant") continue;
    lastAssistantMessage = message;
    if (message.text.trim().length === 0) continue;
    lastAssistantTextMessage = message;
    if (hasFinalStopStep(message)) lastFinalAssistantMessage = message;
  }
  return {
    lastAssistantMessage,
    lastAssistantTextMessage,
    lastFinalAssistantMessage,
  };
};
