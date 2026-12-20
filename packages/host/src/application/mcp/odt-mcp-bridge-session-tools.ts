import {
  ODT_SESSION_TOOL_RESPONSE_SCHEMAS,
  ODT_SUBAGENT_TOOL_RESPONSE_SCHEMAS,
  type OdtSubagentToolName,
  ODT_TOOL_SCHEMAS,
  type OdtSessionToolName,
} from "@openducktor/contracts";
import type { OdtRequestCaller } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { JSONType, z } from "zod";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import type { SessionDirectoryError } from "../session-directory/session-directory-service";
import type { SessionToolCaller } from "../session-directory/session-tools";
import { parseResponse, parseToolInput } from "./odt-mcp-bridge-model";
import {
  type OdtMcpBridgeError,
  type OdtMcpToolContext,
  resolveRequestCaller,
  isDirectCaller,
} from "./odt-mcp-bridge-tool-context";

export type OdtMcpSessionToolsError = OdtMcpBridgeError | SessionDirectoryError | HostError;

export type OdtSessionToolResult = z.output<
  | (typeof ODT_SESSION_TOOL_RESPONSE_SCHEMAS)[OdtSessionToolName]
  | (typeof ODT_SUBAGENT_TOOL_RESPONSE_SCHEMAS)[OdtSubagentToolName]
>;

/**
 * A managed sender uses its own session identity from the runner. Only its direct parent
 * can send a follow-up to a delegated session through the session tools.
 */
export const executeOdtMcpSessionTool = (
  context: OdtMcpToolContext,
  toolName: OdtSessionToolName,
  rawInput: JSONType,
  caller: OdtRequestCaller,
): Effect.Effect<OdtSessionToolResult, OdtMcpSessionToolsError> =>
  Effect.gen(function* () {
    const workspaceIdOf = (workspaceId: string | undefined) =>
      workspaceId === undefined
        ? Effect.fail(
            new HostValidationError({
              field: "workspaceId",
              message: `Session tool ${toolName} needs the workspaceId of the calling session.`,
            }),
          )
        : Effect.succeed(workspaceId);
    const callerOf = (
      workspaceId: string,
    ): Effect.Effect<SessionToolCaller, OdtMcpSessionToolsError> =>
      caller === null
        ? Effect.succeed(undefined)
        : resolveRequestCaller(context.savedOwners, workspaceId, caller).pipe(
            Effect.map((owner) => ({ ...owner, direct: isDirectCaller(caller, owner) })),
          );
    const tools = context.sessionTools;
    switch (toolName) {
      case "odt_list_sessions": {
        const { workspaceId, ...input } = yield* parseToolInput(
          toolName,
          ODT_TOOL_SCHEMAS.odt_list_sessions,
          rawInput,
        );
        const result = yield* tools.list(yield* workspaceIdOf(workspaceId), input);
        return yield* parseResponse(toolName, ODT_SESSION_TOOL_RESPONSE_SCHEMAS[toolName], result);
      }
      case "odt_read_session": {
        const { workspaceId, ...input } = yield* parseToolInput(
          toolName,
          ODT_TOOL_SCHEMAS.odt_read_session,
          rawInput,
        );
        const result = yield* tools.read(yield* workspaceIdOf(workspaceId), input);
        return yield* parseResponse(toolName, ODT_SESSION_TOOL_RESPONSE_SCHEMAS[toolName], result);
      }
      case "odt_send_session_message": {
        const { workspaceId, ...input } = yield* parseToolInput(
          toolName,
          ODT_TOOL_SCHEMAS.odt_send_session_message,
          rawInput,
        );
        const scopedWorkspaceId = yield* workspaceIdOf(workspaceId);
        const result = yield* tools.send(
          scopedWorkspaceId,
          yield* callerOf(scopedWorkspaceId),
          input,
        );
        return yield* parseResponse(toolName, ODT_SESSION_TOOL_RESPONSE_SCHEMAS[toolName], result);
      }
      case "odt_wait_session_reply": {
        const { workspaceId, ...input } = yield* parseToolInput(
          toolName,
          ODT_TOOL_SCHEMAS.odt_wait_session_reply,
          rawInput,
        );
        const result = yield* tools.wait(yield* workspaceIdOf(workspaceId), input);
        return yield* parseResponse(toolName, ODT_SESSION_TOOL_RESPONSE_SCHEMAS[toolName], result);
      }
    }
  });
