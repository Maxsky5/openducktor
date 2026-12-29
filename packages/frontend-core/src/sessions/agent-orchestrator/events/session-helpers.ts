import { recordImageGenerationEnd } from "../support/image-generation-settlement";
import type { AgentSessionState } from "../../../types/agent-orchestrator";
import { settleDanglingTodoToolMessages } from "../agent-tool-messages";
import type { SessionEventContext, SessionPart } from "./session-event-types";

export const eventTimestampMs = (timestamp: string): number => {
  const parsed = Date.parse(timestamp);
  return Number.isNaN(parsed) ? Date.now() : parsed;
};

const shouldClearTurnFromCurrentState = (current: AgentSessionState): boolean => {
  return (
    current.status !== "error" &&
    current.pendingApprovals.length === 0 &&
    current.pendingQuestions.length === 0
  );
};

export const settleSessionToIdle = (
  context: Pick<SessionEventContext, "session" | "store">,
  timestamp: string,
): boolean => {
  let shouldClear = false;
  context.store.updateSession(context.session.identity, (current) => {
    if (current.status === "starting") {
      return current;
    }
    if (
      current.pendingUserMessageStartedAt !== undefined &&
      current.pendingApprovals.length === 0 &&
      current.pendingQuestions.length === 0
    ) {
      return current;
    }

    shouldClear = shouldClearTurnFromCurrentState(current);
    const imageSettled = recordImageGenerationEnd(current, timestamp, "turn_ended");
    const messages = settleDanglingTodoToolMessages(imageSettled, timestamp);
    const didChange = imageSettled !== current || messages !== current.messages;
    if (!didChange) {
      return current;
    }

    return {
      ...imageSettled,
      messages,
    };
  });
  return shouldClear;
};

export const createPrePartTodoSettlement = (
  part: SessionPart,
  timestamp: string,
): ((current: AgentSessionState) => AgentSessionState) => {
  const shouldSettleTodoToolRows = part.kind !== "tool" || part.toolType !== "todo";
  return (current: AgentSessionState): AgentSessionState => {
    if (!shouldSettleTodoToolRows) {
      return current;
    }
    const settledMessages = settleDanglingTodoToolMessages(current, timestamp);
    if (settledMessages === current.messages) {
      return current;
    }
    return {
      ...current,
      messages: settledMessages,
    };
  };
};
