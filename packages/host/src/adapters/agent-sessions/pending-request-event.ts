import type { AgentEvent } from "@openducktor/core";

type PendingRequiredEvent = Extract<
  AgentEvent,
  { type: "approval_required" | "question_required" }
>;

/** The pending request of a native event, without the fields that only the event has. */
export const pendingRequestOf = <Event extends PendingRequiredEvent>(event: Event) => {
  const {
    type: _type,
    externalSessionId: _externalSessionId,
    timestamp: _timestamp,
    sessionRef: _sessionRef,
    parentExternalSessionId: _parentExternalSessionId,
    childExternalSessionId: _childExternalSessionId,
    subagentCorrelationKey: _subagentCorrelationKey,
    ...request
  } = event;
  return request;
};
