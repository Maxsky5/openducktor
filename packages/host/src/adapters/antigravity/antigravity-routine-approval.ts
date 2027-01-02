import type { AgentSessionLiveRef } from "@openducktor/contracts";
import { Effect } from "effect";
import type { RoutineApprovals } from "../../ports/routine-approvals-port";
import type { AntigravityRoutineCall } from "./antigravity-pending-input";

/**
 * Asks the user before Antigravity sends a Routine change. Antigravity waits without a limit for a
 * permission, but it ends a long MCP call. Returns null, or the reason of a refusal.
 */
export const requestRoutineApproval = (
  session: { readonly ref: AgentSessionLiveRef; readonly callerBindingId: string },
  approvals: RoutineApprovals,
  call: AntigravityRoutineCall,
  signal: AbortSignal,
): Promise<string | null> =>
  Effect.runPromise(
    approvals.approveCall({
      ...call,
      workspaceId: session.ref.workspaceId,
      caller: { runtime: "antigravity", callerBindingId: session.callerBindingId },
    }),
    { signal },
  );
