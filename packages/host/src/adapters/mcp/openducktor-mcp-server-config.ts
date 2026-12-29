import type { RuntimeKind } from "@openducktor/contracts";
import { Effect } from "effect";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import {
  buildOpenDucktorMcpBridgeEnvironment,
  type OpenDucktorMcpBridgeConnection,
  type OpenDucktorMcpBridgeEnvironment,
} from "./openducktor-mcp-environment";

/** The MCP host bridge that gives the runtimes of a workspace its connection. */
type McpBridgeConnectionSource = {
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

export const createOpenDucktorMcpServerConfigResolver =
  ({
    bridge,
    runtimeKind,
  }: {
    bridge: McpBridgeConnectionSource;
    runtimeKind: RuntimeKind;
  }): OpenDucktorMcpServerConfigResolver =>
  (workspaceId) =>
    Effect.gen(function* () {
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
