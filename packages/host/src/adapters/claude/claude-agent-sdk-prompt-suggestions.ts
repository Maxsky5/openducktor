import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ClaudePromptSuggestionEvent, ClaudeSessionContext } from "./claude-agent-sdk-types";

/**
 * Publishes a `prompt_suggestion` frame as a live event, outside the transcript. The SDK sends at
 * most one per turn, after `result`, and only for the root session of the query. Returns true
 * when the frame was a suggestion.
 */
export const emitClaudePromptSuggestion = ({
  emit,
  message,
  session,
  timestamp,
}: {
  emit: (event: ClaudePromptSuggestionEvent) => void;
  message: SDKMessage;
  session: Pick<ClaudeSessionContext, "externalSessionId">;
  timestamp: string;
}): boolean => {
  if (message.type !== "prompt_suggestion") return false;
  emit({
    type: "session_prompt_suggestion",
    externalSessionId: session.externalSessionId,
    timestamp,
    suggestion: message.suggestion,
  });
  return true;
};
