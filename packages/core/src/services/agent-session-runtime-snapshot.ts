import type {
  AgentPendingApprovalRequest,
  AgentPendingQuestionRequest,
  AgentSessionActivity,
  ExternalSessionId,
} from "../types/agent-orchestrator";

type AgentSessionRuntimeActivity = AgentSessionActivity;

export type AgentSessionActivityInput = {
  runtimeActivity: AgentSessionRuntimeActivity;
  pendingApprovals: readonly unknown[];
  pendingQuestions: readonly Pick<AgentPendingQuestionRequest, "blocking">[];
};

/**
 * Classifies one normalized live runtime snapshot.
 *
 * Precedence is intentionally deterministic and runtime-agnostic:
 * live questions > live approvals > runtime activity. Persisted pending
 * hints are recovery data only and must be resolved before calling this helper.
 */
export const classifyAgentSessionActivity = ({
  runtimeActivity,
  pendingApprovals,
  pendingQuestions,
}: AgentSessionActivityInput): AgentSessionActivity => {
  if (pendingQuestions.some((request) => request.blocking !== false)) {
    return "waiting_for_question";
  }
  if (pendingApprovals.length > 0) {
    return "waiting_for_permission";
  }
  return runtimeActivity;
};

export const agentSessionStatusFromActivity = (
  classification: AgentSessionActivity,
): "running" | "idle" => {
  if (classification === "running" || classification === "retrying") {
    return "running";
  }
  return "idle";
};

export type AgentSessionRuntimeSnapshotSource = {
  parentExternalSessionId?: ExternalSessionId;
  title: string;
  startedAt: string;
  runtimeActivity: AgentSessionRuntimeActivity;
  foregroundTurnActive?: boolean;
  pendingApprovals: AgentPendingApprovalRequest[];
  pendingQuestions: AgentPendingQuestionRequest[];
};
