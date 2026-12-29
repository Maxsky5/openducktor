import { RUNTIME_DESCRIPTORS_BY_KIND, type RuntimeKind } from "@openducktor/contracts";
import { Effect } from "effect";
import { type HostError, HostResourceError, HostValidationError } from "../../effect/host-errors";
import {
  buildOpenDucktorMcpBridgeEnvironment,
  type OpenDucktorMcpBridgeConnection,
  type OpenDucktorMcpBridgeEnvironment,
} from "./openducktor-mcp-environment";

/** The MCP host bridge that gives the runtimes of a workspace its connection. */
export type McpBridgeConnectionSource = {
  ensureConnection(input: {
    workspaceId: string;
  }): Effect.Effect<OpenDucktorMcpBridgeConnection, HostError>;
};

/** The managed OpenDucktor MCP server, bound to one workspace. */
type OpenDucktorMcpServerConfig = {
  readonly environment: OpenDucktorMcpBridgeEnvironment;
};

/** Resolves the managed MCP server of one workspace. */
export type OpenDucktorMcpServerConfigResolver = (
  workspaceId: string,
) => Effect.Effect<OpenDucktorMcpServerConfig, HostError>;

export const createOpenDucktorMcpServerConfigResolver = ({
  resolveBridge,
  runtimeKind,
}: {
  resolveBridge: () => McpBridgeConnectionSource | undefined;
  runtimeKind: RuntimeKind;
}): OpenDucktorMcpServerConfigResolver => {
  const runtimeName = RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label;
  return (workspaceId) =>
    Effect.gen(function* () {
      const bridge = resolveBridge();
      if (!bridge) {
        return yield* new HostResourceError({
          resource: "mcp-host-bridge",
          operation: "openducktorMcpServerConfig.resolve",
          message: `${runtimeName} workflow tools require the OpenDucktor MCP host bridge. Check the MCP bridge in Diagnostics.`,
        });
      }
      const connection = yield* bridge.ensureConnection({ workspaceId });
      const environment = yield* Effect.try({
        try: () => buildOpenDucktorMcpBridgeEnvironment(connection, runtimeKind),
        catch: (cause) =>
          cause instanceof HostValidationError
            ? cause
            : new HostValidationError({ message: String(cause), cause }),
      });
      return { environment };
    });
};
