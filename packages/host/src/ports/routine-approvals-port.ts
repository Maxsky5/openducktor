import type { OdtCaller, OdtRoutineChangeToolName } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { JSONType } from "zod";

/** One Routine change tool call, as a harness shows it before it sends the MCP call. */
export type RoutineToolCall = {
  toolName: OdtRoutineChangeToolName;
  workspaceId: string;
  caller: OdtCaller;
  input: JSONType;
};

/** What a runtime adapter uses to ask the user before the harness sends a Routine change call. */
export type RoutineApprovals = {
  /**
   * Asks the user to approve the call. Returns null when the harness can send it, or the reason to
   * refuse it. A call with invalid input also returns null, because the tool then reports it.
   */
  approveCall(call: RoutineToolCall): Effect.Effect<string | null>;
};
