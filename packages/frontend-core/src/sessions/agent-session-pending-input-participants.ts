import { toAgentSessionIdentity } from "../lib/agent-session-identity";
import type {
  AgentApprovalRequest,
  AgentQuestionRequest,
  AgentSessionIdentity,
} from "../types/agent-orchestrator";

export type AgentPendingInputRequest = Pick<
  AgentApprovalRequest | AgentQuestionRequest,
  "responseSession" | "source"
>;

export type AgentPendingInputParticipants = {
  responseSession: AgentSessionIdentity;
  subagentChildSession: AgentSessionIdentity | null;
};

export const resolveAgentPendingInputParticipants = (
  currentSession: AgentSessionIdentity,
  request: AgentPendingInputRequest | undefined,
): AgentPendingInputParticipants => {
  const responseSession = request?.responseSession ?? currentSession;
  const sessionForExternalId = (externalSessionId: string): AgentSessionIdentity => {
    if (currentSession.externalSessionId === externalSessionId) {
      return currentSession;
    }
    if (responseSession.externalSessionId === externalSessionId) {
      return responseSession;
    }
    return toAgentSessionIdentity({
      ...currentSession,
      externalSessionId,
    });
  };

  if (request?.source?.kind !== "subagent") {
    return { responseSession, subagentChildSession: null };
  }

  return {
    responseSession,
    subagentChildSession: sessionForExternalId(request.source.childExternalSessionId),
  };
};
