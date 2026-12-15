import {
  type OdtSubagentToolName,
  ODT_SUBAGENT_TOOL_RESPONSE_SCHEMAS,
  ODT_SUBAGENT_TOOL_SCHEMAS,
} from "@openducktor/contracts";
import type { OdtRequestCaller, RuntimeSessionOwner } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { JSONType, z } from "zod";
import { HostValidationError, type HostError } from "../../effect/host-errors";
import { parseToolInput, parseResponse } from "./odt-mcp-bridge-model";
import {
  type OdtMcpToolContext,
  isDirectCaller,
  resolveRequestCaller,
} from "./odt-mcp-bridge-tool-context";

export type SubagentCaller = { workspaceId: string; owner: RuntimeSessionOwner };
type Input<Name extends OdtSubagentToolName> = z.output<(typeof ODT_SUBAGENT_TOOL_SCHEMAS)[Name]>;
type Output<Name extends OdtSubagentToolName> = z.output<
  (typeof ODT_SUBAGENT_TOOL_RESPONSE_SCHEMAS)[Name]
>;
export type SubagentTools = {
  [Name in OdtSubagentToolName]: (
    caller: SubagentCaller,
    input: Input<Name>,
  ) => Effect.Effect<Output<Name>, HostError>;
};

const inputs: { [N in OdtSubagentToolName]: z.ZodType<Input<N>> } = ODT_SUBAGENT_TOOL_SCHEMAS;
const outputs: { [N in OdtSubagentToolName]: z.ZodType<Output<N>> } =
  ODT_SUBAGENT_TOOL_RESPONSE_SCHEMAS;

export function executeSubagentTool<Name extends OdtSubagentToolName>(
  context: OdtMcpToolContext,
  name: Name,
  body: JSONType,
  caller: OdtRequestCaller,
) {
  return Effect.gen(function* () {
    const input = yield* parseToolInput<Input<Name>>(name, inputs[name], body);
    const { workspaceId } = input;
    if (!context.subagents)
      return yield* new HostValidationError({
        field: "runner",
        message:
          "This runner cannot enforce subagent permissions. Update both the server and the runner.",
      });
    if (!workspaceId || !caller)
      return yield* new HostValidationError({
        field: "caller",
        message: "Start this tool from an active OpenDucktor session.",
      });
    const owner = yield* resolveRequestCaller(context.savedOwners, workspaceId, caller);
    if (!isDirectCaller(caller, owner))
      return yield* new HostValidationError({
        field: "caller",
        message:
          "Call this tool directly from the active OpenDucktor session. Native descendants cannot act for it.",
      });
    const result = yield* context.subagents[name]({ workspaceId, owner }, input);
    return yield* parseResponse<Output<Name>, Output<Name>>(name, outputs[name], result);
  });
}
