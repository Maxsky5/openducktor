import type { RuntimeApprovalReplyOutcome } from "@openducktor/contracts";
import { useCallback, useMemo, useState } from "react";
import type { AgentApprovalRequest, AgentSessionIdentity } from "../../types/agent-orchestrator";
import {
  type AgentSessionRequestState,
  removeAgentSessionRequestValue,
  selectPendingAgentSessionRequestValues,
  setAgentSessionRequestValue,
} from "./agent-session-request-state";
import { usePendingRequestTarget } from "./use-pending-request-target";

type UseAgentSessionApprovalActionsParams = {
  sessionIdentity: AgentSessionIdentity | null;
  pendingApprovals: readonly AgentApprovalRequest[];
  canReplyToApprovals: boolean;
  replyAgentApproval: (
    session: AgentSessionIdentity,
    request: AgentApprovalRequest,
    outcome: RuntimeApprovalReplyOutcome,
  ) => Promise<void>;
};

export function useAgentSessionApprovalActions({
  sessionIdentity,
  pendingApprovals,
  canReplyToApprovals,
  replyAgentApproval,
}: UseAgentSessionApprovalActionsParams) {
  const [submittingApprovalBySessionKey, setSubmittingApprovalBySessionKey] = useState<
    AgentSessionRequestState<boolean>
  >({});
  const [approvalReplyErrorBySessionKey, setApprovalReplyErrorBySessionKey] = useState<
    AgentSessionRequestState<string>
  >({});
  const { session, sessionKey, requestIds, findRequest } = usePendingRequestTarget(
    sessionIdentity,
    pendingApprovals,
  );

  const isSubmittingApprovalByRequestId = useMemo(() => {
    if (!sessionKey) {
      return {};
    }
    return selectPendingAgentSessionRequestValues(
      submittingApprovalBySessionKey,
      sessionKey,
      requestIds,
    );
  }, [requestIds, sessionKey, submittingApprovalBySessionKey]);

  const approvalReplyErrorByRequestId = useMemo(() => {
    if (!sessionKey) {
      return {};
    }
    return selectPendingAgentSessionRequestValues(
      approvalReplyErrorBySessionKey,
      sessionKey,
      requestIds,
    );
  }, [approvalReplyErrorBySessionKey, requestIds, sessionKey]);

  const onReplyApproval = useCallback(
    async (requestId: string, outcome: RuntimeApprovalReplyOutcome): Promise<void> => {
      if (!session || !sessionKey || !canReplyToApprovals) {
        return;
      }
      const request = findRequest(requestId);
      if (!request) {
        return;
      }

      setSubmittingApprovalBySessionKey((current) =>
        setAgentSessionRequestValue(current, sessionKey, requestId, true),
      );
      setApprovalReplyErrorBySessionKey((current) =>
        removeAgentSessionRequestValue(current, sessionKey, requestId),
      );

      try {
        await replyAgentApproval(session, request, outcome);
      } catch (error) {
        const message =
          error instanceof Error && error.message.trim().length > 0
            ? error.message
            : "Failed to reply to approval request.";
        setApprovalReplyErrorBySessionKey((current) =>
          setAgentSessionRequestValue(current, sessionKey, requestId, message),
        );
      } finally {
        setSubmittingApprovalBySessionKey((current) =>
          removeAgentSessionRequestValue(current, sessionKey, requestId),
        );
      }
    },
    [canReplyToApprovals, replyAgentApproval, findRequest, session, sessionKey],
  );

  return {
    isSubmittingApprovalByRequestId,
    approvalReplyErrorByRequestId,
    onReplyApproval,
  } satisfies {
    isSubmittingApprovalByRequestId: Record<string, boolean>;
    approvalReplyErrorByRequestId: Record<string, string>;
    onReplyApproval: (requestId: string, outcome: RuntimeApprovalReplyOutcome) => Promise<void>;
  };
}
