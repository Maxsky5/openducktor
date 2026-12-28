import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import { useStableAgentSessionIdentity } from "../../lib/use-stable-agent-session-identity";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";

/** The session that a reply goes to, and a stable reader of its present pending requests. */
export const usePendingRequestTarget = <Request extends { requestId: string }>(
  sessionIdentity: AgentSessionIdentity | null,
  pendingRequests: readonly Request[],
) => {
  const session = useStableAgentSessionIdentity(sessionIdentity);
  const requestIds = useMemo(
    () => pendingRequests.map((request) => request.requestId),
    [pendingRequests],
  );
  const requestById = useMemo(
    () => new Map(pendingRequests.map((request) => [request.requestId, request])),
    [pendingRequests],
  );
  const requestByIdRef = useRef(requestById);
  useLayoutEffect(() => {
    requestByIdRef.current = requestById;
  }, [requestById]);
  const findRequest = useCallback(
    (requestId: string): Request | undefined => requestByIdRef.current.get(requestId),
    [],
  );
  return {
    session,
    sessionKey: session ? agentSessionIdentityKey(session) : null,
    requestIds,
    findRequest,
  };
};
