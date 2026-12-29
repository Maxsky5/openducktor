import type { AgentEvent } from "@openducktor/core";
import type { CodexCanonicalEvent } from "./codex-canonical-events";
import { requireNormalizedCodexToolInvocation } from "./codex-tool-normalizer";

const projectCodexCanonicalEvent = (event: CodexCanonicalEvent): AgentEvent => {
  const timestamp = event.timestamp ?? new Date().toISOString();
  if (event.kind === "tool") {
    return {
      type: "assistant_part",
      externalSessionId: event.threadId,
      timestamp,
      part: requireNormalizedCodexToolInvocation(event.invocation),
    };
  }

  if (event.kind === "stream_part") {
    return {
      type: "assistant_part",
      externalSessionId: event.threadId,
      timestamp,
      part: event.part,
    };
  }

  if (event.kind === "user_message") {
    const userMessage: AgentEvent = {
      type: "user_message",
      externalSessionId: event.threadId,
      timestamp,
      messageId: event.messageId,
      message: event.message,
      parts: event.displayParts,
      state: event.state,
    };
    if (event.model) {
      userMessage.model = event.model;
    }
    if (event.resolvedQuestionRequestIds !== undefined) {
      userMessage.resolvedQuestionRequestIds = event.resolvedQuestionRequestIds;
    }
    return userMessage;
  }

  if (event.kind === "assistant_message") {
    const assistantMessage: AgentEvent = {
      type: "assistant_message",
      externalSessionId: event.threadId,
      timestamp,
      messageId: event.messageId,
      message: event.message,
    };
    if (event.model) {
      assistantMessage.model = event.model;
    }
    if (event.questionRequest) {
      assistantMessage.questionRequest = event.questionRequest;
    }
    if (event.forkPoint) {
      assistantMessage.forkPoint = event.forkPoint;
    }
    return assistantMessage;
  }

  if (event.kind === "turn_error") {
    return {
      type: "turn_error",
      externalSessionId: event.threadId,
      timestamp,
      messageId: event.messageId,
      message: event.message,
      usageLimit: event.usageLimit,
    };
  }

  if (event.kind === "session_error") {
    return {
      type: "session_error",
      externalSessionId: event.threadId,
      timestamp,
      message: event.message,
    };
  }

  if (event.kind === "session_idle") {
    return {
      type: "session_idle",
      externalSessionId: event.threadId,
      timestamp,
      turnOutcome: event.turnOutcome,
    };
  }

  if (event.kind === "todo_update") {
    return {
      type: "session_todos_updated",
      externalSessionId: event.threadId,
      timestamp,
      todos: event.todos,
    };
  }

  return {
    type: event.kind,
    externalSessionId: event.threadId,
    timestamp,
    messageId: event.messageId,
    message: event.message,
  };
};

export const projectCodexCanonicalEvents = (events: CodexCanonicalEvent[]): AgentEvent[] =>
  events.map(projectCodexCanonicalEvent);
