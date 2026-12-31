import type { NodeRuntimeProfileSource } from "./runner/node-runtime-profile-composition";
import type { RunnerNetwork } from "./runner-network";
import type { TaskWorkflowVersionCache } from "../../ports/task-workflow-port";
import type { BrowserService } from "../../application/browser/browser-service-types";
import type { Effect } from "effect";
import type { McpBridgeDiscoveryMode } from "../../adapters/mcp/mcp-bridge-discovery-file";
import type { createMcpHostBridgeServer } from "../../adapters/mcp/mcp-host-bridge-server";
import type { RuntimeStarterPort } from "../../ports/runtime-registry-port";
import type { CreateNodeHostDefaultPortsInput } from "./runner/node-machine-ports";
import type { NodeServerCore, NodeServerCoreInput } from "./server/node-server-core-types";

export type CreateNodeHostCommandRouterInput = CreateNodeHostDefaultPortsInput &
  NodeServerCoreInput & {
    clientVersion?: string;
    mcpBridgeDiscoveryMode: McpBridgeDiscoveryMode;
    mcpHostBridge?: typeof createMcpHostBridgeServer;
    /**
     * Reports the start and end of the one-time import of legacy data, so a shell can show
     * progress. `finished` also runs when the import fails.
     */
    onHostDatabaseImport?: (phase: "started" | "finished") => Effect.Effect<void, never>;
    /** Replaces the native runtime starters, for example in tests. */
    runtimeStarter?: RuntimeStarterPort;
    /** Reads profiles and secrets from another source while the host owns its own store. */
    runtimeProfileSource?: NodeRuntimeProfileSource;
    /** Replaces the host version cache, for example in tests. */
    taskWorkflows?: TaskWorkflowVersionCache;
  };

/** The shell uses the server for machine resources. Interactive browser tabs stay local. */
export type EffectNodeHostCommandRouter = Omit<NodeServerCore, "createSide" | "runners"> & {
  readonly runnerNetwork: RunnerNetwork;
  readonly browserService: BrowserService;
};
