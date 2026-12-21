import type { AgentSessionHistoryMessage } from "@openducktor/core";

/**
 * Keeps only the messages that hold subagent parts or subagent runs, with only those parts and no
 * text. A client reads this history to list the subagents of a session without its transcript.
 */
export const withSubagentContentOnly = (
  history: readonly AgentSessionHistoryMessage[],
): AgentSessionHistoryMessage[] =>
  history.flatMap((message): AgentSessionHistoryMessage[] => {
    if (message.role === "system") return [];
    const parts = message.parts.filter((part) => part.kind === "subagent");
    if (parts.length === 0 && !message.subagentRuns?.length) return [];
    return message.role === "user"
      ? [{ ...message, text: "", parts, displayParts: [] }]
      : [{ ...message, text: "", parts }];
  });
