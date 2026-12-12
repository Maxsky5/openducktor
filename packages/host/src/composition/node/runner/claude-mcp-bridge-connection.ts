import { Effect } from "effect";
import type { McpBridgeConnectionSource } from "../../../adapters/mcp/openducktor-mcp-server-config";
import { HostOperationError } from "../../../effect/host-errors";

export const resolveClaudeMcpBridgeConnection = (
  bridge: McpBridgeConnectionSource | undefined,
  workspaceId: string,
) =>
  bridge
    ? bridge.ensureConnection({ workspaceId }).pipe(
        Effect.mapError(
          (cause) =>
            new HostOperationError({
              operation: "claude-agent-sdk.resolve-mcp-bridge",
              message: cause.message,
              cause,
            }),
        ),
      )
    : Effect.fail(
        new HostOperationError({
          operation: "claude-agent-sdk.resolve-mcp-bridge",
          message: "Claude Agent SDK requires an initialized MCP host bridge.",
        }),
      );
