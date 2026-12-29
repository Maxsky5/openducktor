import type { AgentSessionLiveRef } from "@openducktor/contracts";
import { HostValidationError } from "../../effect/host-errors";
import type { OpenCodeLiveSession } from "./opencode-live-session-state-policy";
import type { OpenCodePendingRoute } from "./opencode-pending-request-router";

export const resolveOpenCodePendingApproval = (
  input: AgentSessionLiveRef & { requestId: string },
  requirePendingRoute: (
    ref: AgentSessionLiveRef,
    requestId: string,
    kind: "approval",
  ) => OpenCodePendingRoute,
  requireSession: (ref: AgentSessionLiveRef) => OpenCodeLiveSession,
) => {
  const route = requirePendingRoute(input, input.requestId, "approval");
  const owner = requireSession(route.ref);
  const request = owner.snapshot.pendingApprovals.find(
    (request) => request.requestId === route.occurrenceId,
  );
  if (!request)
    throw new HostValidationError({
      field: "requestId",
      message: "The approval is no longer pending. Reload the session.",
    });
  return { owner: route.ref, request };
};
