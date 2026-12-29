import { type HostError, HostResourceError } from "../../effect/host-errors";
import type { AgentSessionControlContinueInterruptedTurnInput } from "../../ports/agent-session-live-adapter-port";
import { AgentSessionResumeError } from "../../ports/agent-session-resume-error";
import { toLiveSessionRef } from "./live-session-ref";

export const toContinuationResolutionError = (
  cause: HostError,
  input: AgentSessionControlContinueInterruptedTurnInput,
): HostError => {
  if (cause instanceof HostResourceError && cause.resource === "agent_session_live_adapter") {
    return new AgentSessionResumeError({
      reason: "runtime_unavailable",
      sessionRef: toLiveSessionRef(input),
      operation: "agent-session.continue-interrupted-turn",
      message: cause.message,
      cause,
    });
  }
  return cause;
};
