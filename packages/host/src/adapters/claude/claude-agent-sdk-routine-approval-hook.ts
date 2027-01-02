import type { HookCallback, HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";
import {
  isOdtRoutineChangeToolName,
  ODT_MCP_SERVER_NAME,
  ODT_ROUTINE_APPROVAL_TIMEOUT_MS,
  ODT_ROUTINE_CHANGE_TOOL_NAMES,
  parseOdtRuntimeToolId,
  toClaudeOdtToolId,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { RoutineApprovals } from "../../ports/routine-approvals-port";
import {
  parseClaudeCanonicalJsonObject,
  parseClaudePreToolUseIngress,
} from "./claude-agent-sdk-ingress-schemas";
import type { ClaudeSessionContext } from "./claude-agent-sdk-types";

const deny = (message: string) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "deny" as const,
    permissionDecisionReason: message,
  },
});

/**
 * Asks the user before Claude sends a Routine change. Claude moves an MCP call of more than two
 * minutes to the background, and a hook has its own time limit, so the wait is here. Hooks also run
 * in `bypassPermissions`. The MCP bridge then uses this approval.
 */
export const createClaudeRoutineApprovalHook = ({
  session,
  routineApprovals,
}: {
  session: ClaudeSessionContext;
  routineApprovals: RoutineApprovals;
}): HookCallbackMatcher => {
  const hook: HookCallback = async (hookInput, _toolUseId, { signal }) => {
    const call = parseClaudePreToolUseIngress(hookInput);
    const toolName = parseOdtRuntimeToolId(ODT_MCP_SERVER_NAME, call.tool_name);
    if (toolName === null || !isOdtRoutineChangeToolName(toolName)) return {};
    // Claude sends the MCP calls of its subagents with the identity of the main session.
    if (call.agent_id)
      return deny("A subagent cannot change Routines. Return the request to the main session.");
    const refusal = await Effect.runPromise(
      routineApprovals.approveCall({
        toolName,
        workspaceId: session.input.workspaceId,
        caller: { runtime: "claude", runtimeSessionId: session.externalSessionId },
        input: parseClaudeCanonicalJsonObject(call.tool_input, "claudeRoutineToolInput"),
      }),
      { signal },
    );
    return refusal === null ? {} : deny(refusal);
  };
  return {
    matcher: ODT_ROUTINE_CHANGE_TOOL_NAMES.map((name) =>
      toClaudeOdtToolId(ODT_MCP_SERVER_NAME, name),
    ).join("|"),
    hooks: [hook],
    timeout: ODT_ROUTINE_APPROVAL_TIMEOUT_MS / 1000,
  };
};
