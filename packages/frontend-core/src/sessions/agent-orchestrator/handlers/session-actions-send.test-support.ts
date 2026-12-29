import type { AcceptedAgentUserMessage, AgentEnginePort } from "@openducktor/core";
import { serializeAgentUserMessagePartsToText } from "@openducktor/core";

export const acceptedUserMessage = (
  input: Pick<Parameters<AgentEnginePort["submitUserMessage"]>[0], "externalSessionId" | "parts">,
  messageId = "accepted-user-message",
): AcceptedAgentUserMessage => {
  return {
    type: "user_message",
    externalSessionId: input.externalSessionId,
    timestamp: "2026-02-22T08:00:01.000Z",
    messageId,
    message: serializeAgentUserMessagePartsToText(input.parts),
    parts: [],
    state: "read",
  };
};

/** Wraps an accepted message in the submit result that a started turn returns. */
export const acceptedSubmitResult = (
  input: Parameters<typeof acceptedUserMessage>[0],
): Awaited<ReturnType<AgentEnginePort["submitUserMessage"]>> => ({
  kind: "accepted",
  acceptedMessage: acceptedUserMessage(input),
});
