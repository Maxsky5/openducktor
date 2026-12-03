import {
  buildUserMessageContent,
  readUserMessageText,
  type UserMessageContent,
} from "@openducktor/frontend-core/sessions/messages/agent-chat-user-message-content";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import {
  readSentBrowserAnnotations,
  type SentBrowserAnnotation,
} from "@/features/browser-annotations/browser-annotation-message";

export type UserMessageDisplayContentResult = UserMessageContent & {
  annotations: SentBrowserAnnotation[] | null;
};

/**
 * Reads the displayed content of a user message, with any trailing browser annotations split off
 * into chips. Both the message bubble and prompt recall use this so they show the same text and
 * reference chips.
 */
export const readUserMessageDisplayContent = (
  message: AgentChatMessage,
): UserMessageDisplayContentResult => {
  // Pending browser annotations go after the user text. The chat shows them as chips.
  const sent = readSentBrowserAnnotations(readUserMessageText(message));
  const content = buildUserMessageContent(message, sent?.textEnd ?? null);
  return {
    ...content,
    annotations: sent?.annotations ?? null,
  };
};
