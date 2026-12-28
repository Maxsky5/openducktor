import type { AgentSessionHistoryMessage, AgentStreamPart } from "@openducktor/core";
import type { CodexTurnTiming } from "./codex-app-server-transcript";

const isStopFinishPart = (part: AgentStreamPart): boolean =>
  part.kind === "step" && part.phase === "finish" && part.reason === "stop";

export const applyFinalAssistantTurnMetadata = (
  message: AgentSessionHistoryMessage,
  turnTiming: CodexTurnTiming | null,
): AgentSessionHistoryMessage =>
  turnTiming && message.role === "assistant" && message.parts.some(isStopFinishPart)
    ? { ...message, durationMs: turnTiming.durationMs }
    : message;
