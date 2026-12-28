import type { AgentApprovalRequest, AgentQuestionRequest } from "../types/agent-orchestrator";

type AgentSessionPendingApprovals = {
  pendingApprovals: readonly AgentApprovalRequest[];
};

type AgentSessionPendingQuestions = {
  pendingQuestions: readonly AgentQuestionRequest[];
};

type AgentSessionPendingInput = AgentSessionPendingApprovals & AgentSessionPendingQuestions;

const pendingInputNoun = (count: number, singular: string, plural: string): string =>
  count === 1 ? singular : plural;

export const hasAgentSessionPendingApprovals = (session: AgentSessionPendingApprovals): boolean =>
  session.pendingApprovals.length > 0;

export const hasAgentSessionPendingQuestions = (session: AgentSessionPendingQuestions): boolean =>
  session.pendingQuestions.length > 0;

export const isAgentSessionWaitingInput = (session: AgentSessionPendingInput): boolean =>
  hasAgentSessionPendingApprovals(session) || hasAgentSessionPendingQuestions(session);

export { isAgentSessionBlockedOnInput } from "@openducktor/core";

export const getAgentSessionWaitingInputPlaceholder = ({
  pendingApprovals,
  pendingQuestions,
}: AgentSessionPendingInput): string | null => {
  if (pendingQuestions.length > 0 && pendingApprovals.length > 0) {
    return "Resolve the pending questions and approval requests above to continue";
  }

  if (pendingQuestions.length > 0) {
    return `Answer the pending ${pendingInputNoun(pendingQuestions.length, "question", "questions")} above to continue`;
  }

  if (pendingApprovals.length > 0) {
    return `Respond to the pending ${pendingInputNoun(
      pendingApprovals.length,
      "approval request",
      "approval requests",
    )} above to continue`;
  }

  return null;
};
