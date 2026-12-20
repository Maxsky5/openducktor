import {
  isOdtWorkflowDesignerApprovalToolName,
  isWorkflowDesignerSessionScope,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
  OPENCODE_RUNTIME_DESCRIPTOR,
  OPENCODE_ODT_TOOL_ID_PREFIXES,
  type OdtWorkflowDesignerApprovalToolName,
  parseOdtRuntimeToolId,
  parseOdtWorkflowsToolId,
  type RuntimeApprovalReplyOutcome,
  type AgentSessionLiveRef,
  type AgentToolData,
} from "@openducktor/contracts";
import {
  OPENCODE_WORKFLOW_DESIGNER_MINIMUM_VERSION,
  type OpencodeSessionRuntimeSignal,
} from "@openducktor/adapters-opencode-sdk";
import { normalizeOdtWorkflowToolName, type WorkflowRolePolicyResolver } from "@openducktor/core";
import type { WorkflowDesignerApprovalLedger } from "../../application/mcp/workflows/designer-approval-ledger";
import { HostValidationError } from "../../effect/host-errors";
import type { OpenCodePendingRoute } from "./opencode-pending-request-router";
import type { OpenCodeSessionRefIndex } from "./opencode-live-session-ref-index";
import {
  openCodeActivityFromEvent,
  requireOpenCodeLiveSession,
  type OpenCodeLiveSession,
} from "./opencode-live-session-state-policy";

/** A Workflow designer approval tool call and the arguments that the user reviewed. */
type OpenCodeDesignerApprovalCall = {
  readonly toolName: OdtWorkflowDesignerApprovalToolName;
  readonly input: AgentToolData;
};

/**
 * Use the pending request and its parent chain so reply callers cannot choose a role. Returns the
 * Workflow designer approval tool calls that an allowed `approve_once` reply approves.
 */
export const assertApprovalAllowed = ({
  route,
  outcome,
  sessionsByRef,
  refsByExternalSessionId,
  runtimeId,
  resolveWorkflowRolePolicy,
}: {
  route: OpenCodePendingRoute;
  outcome: RuntimeApprovalReplyOutcome;
  sessionsByRef: ReadonlyMap<string, OpenCodeLiveSession>;
  refsByExternalSessionId: OpenCodeSessionRefIndex;
  runtimeId: string;
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
}): readonly OpenCodeDesignerApprovalCall[] => {
  const requireSession = (ref: AgentSessionLiveRef): OpenCodeLiveSession =>
    requireOpenCodeLiveSession(sessionsByRef, runtimeId, ref);
  if (outcome === "reject") return [];
  const owner = requireSession(route.ref);
  const request = owner.snapshot.pendingApprovals.find(
    (candidate) => candidate.requestId === route.occurrenceId,
  );
  if (!request)
    throw new HostValidationError({
      field: "requestId",
      message: "The OpenCode approval request is no longer pending.",
    });
  // A delegated child runs under the policy of its workflow session, the topmost registered
  // ancestor, even when the child carries the inherited workflow scope. The adapter installs native
  // child policies from the same root.
  let session = owner;
  const visited = new Set<string>();
  while (session.snapshot.parentExternalSessionId) {
    const parentId = session.snapshot.parentExternalSessionId;
    if (visited.has(parentId)) break;
    visited.add(parentId);
    const parentRef = refsByExternalSessionId.find(parentId);
    if (!parentRef) {
      if (session.sessionScope) break;
      throw new HostValidationError({
        field: "parentExternalSessionId",
        message: `Cannot approve this OpenCode request because its parent '${parentId}' is no longer registered. Reject the request or reconnect the selected runtime and retry.`,
        details: {
          ref: route.ref,
          requestId: route.occurrenceId,
          parentExternalSessionId: parentId,
        },
      });
    }
    session = requireSession(parentRef);
  }
  const scope = session.sessionScope;
  const binding = scope?.subagent?.binding;
  if (binding && outcome === "approve_always")
    throw new HostValidationError({
      field: "outcome",
      message: "A subagent cannot save a project grant. Approve once or reject the request.",
    });
  const names = [request.action?.name, request.tool?.name].filter(
    (name): name is string => name !== undefined,
  );
  const workflowsTools = names.filter(
    (name) => parseOdtRuntimeToolId(ODT_WORKFLOWS_MCP_SERVER_NAME, name) !== null,
  );
  if (workflowsTools.length) {
    // Only a Workflow designer session runs the `openducktor_workflows` tools.
    if (binding || !isWorkflowDesignerSessionScope(scope))
      throw new HostValidationError({
        field: "outcome",
        message:
          "Only a Workflow designer session can approve this OpenCode workflow tool. Reject the request.",
        details: { ref: route.ref, requestId: route.occurrenceId },
      });
    const tools = workflowsTools.map(parseOdtWorkflowsToolId);
    const approvalTools = [
      ...new Set(
        tools.filter(
          (tool): tool is OdtWorkflowDesignerApprovalToolName =>
            tool !== null && isOdtWorkflowDesignerApprovalToolName(tool),
        ),
      ),
    ];
    // An approval tool asks each time. A saved project grant would run it without a prompt.
    if (outcome !== "approve_once" && (approvalTools.length > 0 || tools.includes(null)))
      throw new HostValidationError({
        field: "outcome",
        message: "Approve this OpenCode workflow tool once, or reject it.",
        details: { ref: route.ref, requestId: route.occurrenceId },
      });
    // OpenCode sends the arguments of the call in the request (`packages/core/src/tool/mcp.ts`).
    // An older server sends none, so the host could not run the call that the user approves.
    const input = request.tool?.input;
    if (approvalTools.length > 0 && !input)
      throw new HostValidationError({
        field: "outcome",
        message: `OpenCode sent this workflow approval request without the arguments of the call, so OpenDucktor cannot approve it. Workflow designer sessions need OpenCode ${OPENCODE_WORKFLOW_DESIGNER_MINIMUM_VERSION} or later. Reject the request, update OpenCode, restart the runtime, and ask the agent again.`,
        details: { ref: route.ref, requestId: route.occurrenceId },
      });
    return input ? approvalTools.map((toolName) => ({ toolName, input })) : [];
  }
  const rolePolicy =
    binding?.rolePolicy ??
    (scope?.kind === "workflow"
      ? resolveWorkflowRolePolicy({
          ...scope,
          externalSessionId: session.snapshot.ref.externalSessionId,
        })
      : null);
  if (!rolePolicy) return [];
  const role = scope?.kind === "workflow" ? scope.role : "subagent";
  const descriptor = OPENCODE_RUNTIME_DESCRIPTOR;
  let allowedOdt = false;
  const forbid = (): never => {
    throw new HostValidationError({
      field: "outcome",
      message: `The ${role} role cannot approve this OpenCode operation. Reject the request or use an authorized workflow role.`,
      details: { ref: route.ref, requestId: route.occurrenceId, role },
    });
  };
  for (const name of names) {
    const canonical = normalizeOdtWorkflowToolName(name, descriptor.workflowToolAliasesByCanonical);
    if (
      canonical ||
      name.startsWith("odt_") ||
      OPENCODE_ODT_TOOL_ID_PREFIXES.some((prefix) => name.startsWith(prefix))
    ) {
      if (!canonical || !(binding?.mcpTools ?? rolePolicy.tools).includes(canonical)) forbid();
      allowedOdt = true;
    }
    if (
      rolePolicy.readOnly &&
      (name === "edit" || descriptor.readOnlyRoleBlockedTools.some((tool) => tool === name))
    )
      forbid();
  }
  if (!allowedOdt && rolePolicy.readOnly && request.mutation === "mutating") forbid();
  return [];
};

/**
 * Binds the one-time approvals of Workflow designer approval tools to the exact call. OpenCode
 * names only the session in the MCP call (`_meta["ai.opencode/sessionID"]` in
 * `packages/core/src/mcp/client.ts`), and its tool call ID stays in the permission request, so the
 * key is the session, the tool, and the reviewed arguments. The approvals of a session end with its
 * turn, a stop, its release or removal, a reset of the runtime observation, and the release of the
 * runtime.
 */
export const createOpenCodeDesignerApprovals = (
  ledger: Pick<WorkflowDesignerApprovalLedger, "record" | "endSession">,
) => {
  /** The sessions of this runtime that can have unused approvals. */
  const sessions = new Set<string>();
  const end = (runtimeSessionId: string): void => {
    sessions.delete(runtimeSessionId);
    ledger.endSession({ runtimeKind: "opencode", runtimeSessionId });
  };
  return {
    /**
     * Records the approvals of an allowed reply before the reply goes to OpenCode, because
     * OpenCode runs the tool right after it. The request owner is the session that the MCP call
     * names. Returns the removal of the records, for a failed reply.
     */
    record: (route: OpenCodePendingRoute, calls: readonly OpenCodeDesignerApprovalCall[]) => {
      if (calls.length > 0) sessions.add(route.ref.externalSessionId);
      const removals = calls.map((call) =>
        ledger.record({
          runtimeKind: "opencode",
          runtimeSessionId: route.ref.externalSessionId,
          ...call,
        }),
      );
      return () => {
        for (const remove of removals) remove();
      };
    },
    end: (ref: Pick<AgentSessionLiveRef, "externalSessionId">): void => end(ref.externalSessionId),
    release: (refs: readonly AgentSessionLiveRef[]): readonly AgentSessionLiveRef[] => {
      for (const ref of refs) end(ref.externalSessionId);
      return refs;
    },
    /**
     * Ends the approvals of a session whose turn ended or that OpenCode removed. A reset of the
     * event stream of the runtime ends the approvals of all its sessions, because the replayed
     * baseline cannot tell if a turn ended during the gap.
     */
    observe: (signal: OpencodeSessionRuntimeSignal): void => {
      if (signal.type === "observation_reset") for (const id of sessions) end(id);
      else if (signal.type === "session_removed") end(signal.externalSessionId);
      else if (
        signal.type === "session_event" &&
        signal.provenance !== "baseline" &&
        openCodeActivityFromEvent(signal.event) === "idle"
      )
        end(signal.event.externalSessionId);
    },
  };
};
