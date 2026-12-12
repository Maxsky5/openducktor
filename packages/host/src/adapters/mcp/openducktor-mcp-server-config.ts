import { RUNTIME_DESCRIPTORS_BY_KIND, type RuntimeKind } from "@openducktor/contracts";
import { Effect } from "effect";
import { type HostError, HostResourceError, HostValidationError } from "../../effect/host-errors";
import type { ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import type { HostRuntimeDistribution } from "../runtimes/runtime-distribution";
import { resolveOpenDucktorMcpCommand } from "./openducktor-mcp-command";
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

/** Managed OpenDucktor MCP server launch values bound to one workspace. */
type OpenDucktorMcpServerConfig = {
  readonly command: readonly [string, ...string[]];
  readonly environment: OpenDucktorMcpBridgeEnvironment;
};

/** Resolves the managed MCP server of one workspace. */
export type OpenDucktorMcpServerConfigResolver = (
  workspaceId: string,
) => Effect.Effect<OpenDucktorMcpServerConfig, HostError>;

export const createOpenDucktorMcpServerConfigResolver = ({
  resolveBridge,
  runtimeDistribution,
  runtimeKind,
  toolDiscovery,
}: {
  resolveBridge: () => McpBridgeConnectionSource | undefined;
  runtimeDistribution: HostRuntimeDistribution;
  runtimeKind: RuntimeKind;
  toolDiscovery: ToolDiscoveryPort;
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
      const [binary, ...args] = yield* resolveOpenDucktorMcpCommand({
        runtimeDistribution,
        toolDiscovery,
      });
      if (!binary) {
        return yield* new HostValidationError({
          field: "mcpCommand",
          message: "OpenDucktor MCP command cannot be empty.",
        });
      }
      const environment = yield* Effect.try({
        try: () => buildOpenDucktorMcpBridgeEnvironment(connection, runtimeKind),
        catch: (cause) =>
          cause instanceof HostValidationError
            ? cause
            : new HostValidationError({ message: String(cause), cause }),
      });
      return { command: [binary, ...args], environment };
    });
};
