import type { AgentSessionState } from "../../../types/agent-orchestrator";

export const closeBackgroundQuestions = (
  current: Pick<AgentSessionState, "pendingQuestions">,
  requestIds: readonly string[],
): Pick<AgentSessionState, "pendingQuestions"> => {
  const handled = new Set(requestIds);
  const pendingQuestions = current.pendingQuestions.filter(
    (request) => request.blocking !== false || !handled.has(request.requestId),
  );
  // Most user messages close no question. The same list then keeps the readers of it still.
  return {
    pendingQuestions:
      pendingQuestions.length === current.pendingQuestions.length
        ? current.pendingQuestions
        : pendingQuestions,
  };
};
