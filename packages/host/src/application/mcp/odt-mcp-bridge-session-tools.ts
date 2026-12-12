import {
  ODT_SESSION_TOOL_RESPONSE_SCHEMAS,
  ODT_TOOL_SCHEMAS,
  odtCallerSchema,
  type OdtSessionToolName,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { JSONType, z } from "zod";
import { HostValidationError } from "../../effect/host-errors";
import type { SessionDirectoryError } from "../session-directory/session-directory-service";
import type { SessionToolCaller } from "../session-directory/session-tools";
import { parseResponse, parseToolInput } from "./odt-mcp-bridge-model";
import {
  type OdtMcpBridgeError,
  type OdtMcpToolContext,
  splitBridgeCaller,
} from "./odt-mcp-bridge-tool-context";

export type OdtMcpSessionToolsError = OdtMcpBridgeError | SessionDirectoryError;

export type OdtSessionToolResult = z.output<
  (typeof ODT_SESSION_TOOL_RESPONSE_SCHEMAS)[OdtSessionToolName]
>;

/**
 * Runs one session tool in the workspace of the call. The tools have no task lock: every agent can
 * read and message any session of any workspace, which a session link names. A managed caller
 * names its own session as the sender of a message.
 */
export const executeOdtMcpSessionTool = (
  context: OdtMcpToolContext,
  toolName: OdtSessionToolName,
  body: JSONType,
): Effect.Effect<OdtSessionToolResult, OdtMcpSessionToolsError> =>
  Effect.gen(function* () {
    const { caller: rawCaller, input: rawInput } = yield* splitBridgeCaller(toolName, body);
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
      rawCaller === undefined
        ? Effect.succeed(undefined)
        : parseToolInput(toolName, odtCallerSchema, rawCaller).pipe(
            Effect.flatMap((caller) => context.managedCallers.resolve({ workspaceId, caller })),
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
