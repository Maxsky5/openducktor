import type { McpToolInvokeInput } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { JSONType } from "zod";
import type { SavedOwnerResolver } from "../../../application/agent-sessions/saved-owner-resolver";
import { HOST_ERRORS, HostInvariantError, HostOperationError } from "../../../effect/host-errors";
import type { ServerRequestPort } from "../../../ports/server-request-port";
import { McpForwardedToolError } from "../../../application/mcp/mcp-host-bridge-errors";
import { serverCaller } from "../link-caller";

/**
 * Sends one MCP tool call to the server and gives the payload of the server. A tool that the server
 * refused fails with its error payload unchanged. The server answers each tool call with a payload,
 * so another failure means that the runner cannot reach the server, or that it lost the answer. The
 * server can run a call whose answer is lost, so only an unsent call is safe to repeat.
 */
export const createServerMcpToolForwarder =
  (server: ServerRequestPort) =>
  (call: McpToolInvokeInput): Effect.Effect<JSONType, McpForwardedToolError | HostOperationError> =>
    Effect.suspend(() => {
      let sent = false;
      const onSend = () => {
        sent = true;
      };
      return server.request("mcp.toolInvoke", call, { onSend }).pipe(
        Effect.mapError(
          (failure) =>
            new HostOperationError({
              operation: "mcp.toolInvoke",
              message: sent
                ? `The result of ${call.toolName} is unknown: ${failure.message} The OpenDucktor server may have run it. Read the current task or session before you call the tool again.`
                : `The OpenDucktor server is not reachable, so ${call.toolName} did not run: ${failure.message} Check that OpenDucktor runs, then call the tool again.`,
              cause: failure,
            }),
        ),
        Effect.flatMap((result) =>
          result.status === "ok"
            ? Effect.succeed(result.payload)
            : Effect.fail(
                new McpForwardedToolError({
                  message: result.payload.error.message,
                  payload: result.payload,
                }),
              ),
        ),
      );
    });

/**
 * The server part of the caller resolution: the server reads the saved owner of a caller chain of
 * this runner. A caller without a saved owner fails on the server with its `caller` error.
 */
export const createServerSavedOwners = (server: ServerRequestPort): SavedOwnerResolver => ({
  resolve: ({ workspaceId, chain }) =>
    serverCaller(server, HOST_ERRORS)("owner.read", {
      subject: "caller",
      workspaceId,
      caller: chain,
    }).pipe(
      Effect.flatMap(({ owner }) =>
        owner === null
          ? Effect.fail(
              new HostInvariantError({
                invariant: "owner_read_caller",
                message: "The server read no owner for a caller chain.",
              }),
            )
          : Effect.succeed(owner),
      ),
    ),
});
