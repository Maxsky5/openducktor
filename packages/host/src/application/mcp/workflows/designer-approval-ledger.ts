import {
  type AgentToolData,
  isOdtWorkflowDesignerApprovalToolName,
  ODT_WORKFLOW_DESIGNER_TOOLS,
  type OdtCaller,
  type OdtWorkflowDesignerApprovalToolName,
  type OdtWorkflowDesignerToolInputs,
  type OdtWorkflowDesignerToolName,
  type RuntimeKind,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";

/** The runtime session that asked for approval. Its approvals end with its turn. */
type WorkflowDesignerApprovalSession = {
  readonly runtimeKind: RuntimeKind;
  readonly runtimeSessionId: string;
};

/**
 * The arguments of an approval tool call: the reviewed arguments of the runtime request, or the
 * arguments that the bridge parsed. The ledger parses both in the same way.
 */
type WorkflowDesignerApprovalInput =
  | AgentToolData
  | OdtWorkflowDesignerToolInputs[OdtWorkflowDesignerToolName];

/** One approval tool call with its arguments, in the runtime session that asked. */
type WorkflowDesignerApproval = WorkflowDesignerApprovalSession & {
  readonly toolName: OdtWorkflowDesignerApprovalToolName;
  readonly input: WorkflowDesignerApprovalInput;
};

/**
 * The one-time approvals of Workflow designer approval tools that OpenDucktor sent to a runtime.
 * The bridge runs an approval tool of such a runtime only when it can consume the approval of that
 * exact call: same session, tool, and arguments.
 */
export type WorkflowDesignerApprovalLedger = {
  /**
   * Records one approval of the reviewed arguments. Arguments that the tool schema rejects record
   * nothing, because the call fails its input check. The returned function removes the approval
   * again, for a reply that failed.
   */
  record(approval: WorkflowDesignerApproval): () => void;
  /** Consumes one approval. False means that the user did not approve this call in OpenDucktor. */
  consume(approval: WorkflowDesignerApproval): boolean;
  /** Removes the unused approvals of a session whose turn ended, stopped, or was released. */
  endSession(session: WorkflowDesignerApprovalSession): void;
};

const sessionKeyOf = ({ runtimeKind, runtimeSessionId }: WorkflowDesignerApprovalSession): string =>
  JSON.stringify([runtimeKind, runtimeSessionId]);

/**
 * Parses the arguments with the tool input schema, so the reviewed arguments and the arguments of
 * the call compare in the same form. The parse builds each object in the key order of its schema,
 * so the JSON text does not depend on the key order of the runtime. Null means arguments that the
 * tool rejects.
 */
const callKeyOf = ({ toolName, input }: WorkflowDesignerApproval): string | null => {
  const parsed = ODT_WORKFLOW_DESIGNER_TOOLS[toolName].input.safeParse(input);
  return parsed.success ? JSON.stringify([toolName, parsed.data]) : null;
};

/**
 * The entries live only in memory. Each one is one decision of the user, and the tool call that
 * follows the reply consumes it. The runtime adapter ends the approvals of a session when its turn
 * ends, so an unused approval cannot run a later call. A pending OpenCode request does not outlive
 * the host, so no approval needs a durable record.
 */
export const createWorkflowDesignerApprovalLedger = (): WorkflowDesignerApprovalLedger => {
  // A count, because the user can approve two identical parallel calls of one step.
  const sessions = new Map<string, Map<string, number>>();
  const take = (sessionKey: string, callKey: string): boolean => {
    const calls = sessions.get(sessionKey);
    const count = calls?.get(callKey) ?? 0;
    if (!calls || count === 0) return false;
    if (count > 1) calls.set(callKey, count - 1);
    else if (calls.size > 1) calls.delete(callKey);
    else sessions.delete(sessionKey);
    return true;
  };
  return {
    record: (approval) => {
      const callKey = callKeyOf(approval);
      if (callKey === null) return () => {};
      const sessionKey = sessionKeyOf(approval);
      const calls = sessions.get(sessionKey) ?? new Map<string, number>();
      calls.set(callKey, (calls.get(callKey) ?? 0) + 1);
      sessions.set(sessionKey, calls);
      return () => {
        take(sessionKey, callKey);
      };
    },
    consume: (approval) => {
      const callKey = callKeyOf(approval);
      return callKey !== null && take(sessionKeyOf(approval), callKey);
    },
    endSession: (session) => {
      sessions.delete(sessionKeyOf(session));
    },
  };
};

/**
 * OpenCode settles an `ask` rule with a saved project grant, so its approval tool can run without
 * a prompt. The host runs such a call only when OpenDucktor sent a one-time approval for this call.
 * Other runtimes keep the approval flow of the runtime.
 */
export const requireRelayedDesignerApproval = (
  ledger: Pick<WorkflowDesignerApprovalLedger, "consume">,
  toolName: OdtWorkflowDesignerToolName,
  caller: OdtCaller,
  input: WorkflowDesignerApprovalInput,
): Effect.Effect<void, HostValidationError<{ toolName: OdtWorkflowDesignerToolName }>> =>
  Effect.suspend(() => {
    if (caller.runtime !== "opencode" || !isOdtWorkflowDesignerApprovalToolName(toolName))
      return Effect.void;
    if (
      "runtimeSessionId" in caller &&
      ledger.consume({
        runtimeKind: caller.runtime,
        runtimeSessionId: caller.runtimeSessionId,
        toolName,
        input,
      })
    )
      return Effect.void;
    return Effect.fail(
      new HostValidationError({
        field: "approval",
        message: `${toolName} ran without a one-time approval in OpenDucktor, so the host did not run it. OpenCode can approve it from a saved project permission or from another OpenCode client. Remove the saved OpenCode permissions for openducktor_workflows tools, then ask the agent again and approve the call once in OpenDucktor.`,
        details: { toolName },
      }),
    );
  });
