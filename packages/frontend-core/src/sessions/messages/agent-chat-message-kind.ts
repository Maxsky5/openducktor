import { type WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import { AGENT_SESSION_SYSTEM_PROMPT_PREFIX } from "@openducktor/core";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import type { AgentChatToolCallPresentation } from "../send/agent-chat.types";
import { assistantRoleFromMessage, formatTime } from "./message-formatting";

/** What a transcript message is. Each client draws each kind in its own way. */
export type AgentChatMessageKind = {
  timeLabel: string;
  assistantRole: AgentRole | null;
  systemPromptBody: string;
  /** The role header that kinds without their own header show. */
  showSharedHeader: boolean;
  isReasoningMessage: boolean;
  isAssistantMessage: boolean;
  isUserMessage: boolean;
  isToolMessage: boolean;
  isWorkflowToolMessage: boolean;
  isRegularToolMessage: boolean;
  isSubagentMessage: boolean;
  isSessionNoticeMessage: boolean;
  isSystemPromptMessage: boolean;
  /** Kinds that draw a card with their own padding. */
  isRichCardMessage: boolean;
};

/** Prefer the subagent's start time. Never display an approximate message time. */
export const readMessageTimeLabel = (message: AgentChatMessage): string => {
  if (message.meta?.kind === "subagent" && message.meta.startedAtMs !== undefined) {
    return formatTime(message.meta.startedAtMs);
  }
  return message.timestampIsApproximate ? "" : formatTime(message.timestamp);
};

/** True for the system prompt of a session. Desktop folds it, and mobile leaves it out. */
export const isSystemPromptMessage = (message: AgentChatMessage): boolean =>
  message.role === "system" && message.content.startsWith(AGENT_SESSION_SYSTEM_PROMPT_PREFIX);

export const classifyAgentChatMessage = ({
  message,
  toolCallPresentation,
}: {
  message: AgentChatMessage;
  toolCallPresentation: AgentChatToolCallPresentation | null;
}): AgentChatMessageKind => {
  const timeLabel = readMessageTimeLabel(message);
  const meta = message.meta;
  const isReasoningMessage = meta?.kind === "reasoning";
  const isImageGenerationMessage = meta?.kind === "image_generation";
  const isAssistantMessage = message.role === "assistant" && !isImageGenerationMessage;
  const isUserMessage = message.role === "user";
  const isToolMessage = meta?.kind === "tool";
  const isWorkflowToolMessage =
    isToolMessage &&
    (toolCallPresentation?.kind === "workflow" || toolCallPresentation?.kind === "artifact");
  const isRegularToolMessage = isToolMessage && !isWorkflowToolMessage;
  const isSubagentMessage = meta?.kind === "subagent";
  const isSessionNoticeMessage = meta?.kind === "session_notice";
  const isSystemPrompt = isSystemPromptMessage(message);
  const isRichCardMessage =
    isToolMessage ||
    isSubagentMessage ||
    isSessionNoticeMessage ||
    isSystemPrompt ||
    isImageGenerationMessage;
  const systemPromptBody = isSystemPrompt
    ? message.content.slice(AGENT_SESSION_SYSTEM_PROMPT_PREFIX.length).trimStart()
    : "";
  const showSharedHeader =
    !isImageGenerationMessage &&
    !isUserMessage &&
    !isToolMessage &&
    !isReasoningMessage &&
    !isAssistantMessage &&
    !isSessionNoticeMessage &&
    !isSubagentMessage;

  return {
    timeLabel,
    assistantRole: assistantRoleFromMessage(message),
    systemPromptBody,
    showSharedHeader,
    isReasoningMessage,
    isAssistantMessage,
    isUserMessage,
    isToolMessage,
    isWorkflowToolMessage,
    isRegularToolMessage,
    isSubagentMessage,
    isSessionNoticeMessage,
    isSystemPromptMessage: isSystemPrompt,
    isRichCardMessage,
  };
};

/** A finished assistant message with text has a copy action. A streaming one does not. */
export const canCopyAssistantMessage = (
  message: AgentChatMessage,
  isStreamingAssistantMessage: boolean,
): boolean =>
  message.role === "assistant" && message.content.trim().length > 0 && !isStreamingAssistantMessage;

/** The label of the folded text of a runtime system message. */
export const systemMessageLabel = (message: AgentChatMessage): string =>
  message.meta?.kind === "system" ? message.meta.title : "Show system message";
