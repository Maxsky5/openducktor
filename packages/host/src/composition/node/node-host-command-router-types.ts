import type { TaskWorkflowVersionCache } from "../../ports/task-workflow-port";
import type { BrowserService } from "../../application/browser/browser-service-types";
import type { Effect } from "effect";
import type { McpBridgeDiscoveryMode } from "../../adapters/mcp/mcp-bridge-discovery-file";
import type { McpHostBridgeServer } from "../../adapters/mcp/mcp-host-bridge-server";
import type { RuntimeStarterPort } from "../../ports/runtime-registry-port";
import type { LocalAttachmentPort } from "../../ports/local-attachment-port";
import type { LocalAttachmentService } from "../../application/attachments/local-attachment-service";
import type { TerminalService } from "../../application/terminals/terminal-service";
import type { CreateNodeHostDefaultPortsInput } from "./runner/node-machine-ports";
import type { NodeServerCore, NodeServerCoreInput } from "./server/create-node-server-core";

export type CreateNodeHostCommandRouterInput = CreateNodeHostDefaultPortsInput &
  NodeServerCoreInput & {
    clientVersion?: string;
    mcpBridgeDiscoveryMode: McpBridgeDiscoveryMode;
    mcpHostBridge?: McpHostBridgeServer;
    /**
     * Reports the start and end of the one-time import of legacy data, so a shell can show
     * progress. `finished` also runs when the import fails.
     */
    onHostDatabaseImport?: (phase: "started" | "finished") => Effect.Effect<void, never>;
    /** Replaces the native runtime starters, for example in tests. */
    runtimeStarter?: RuntimeStarterPort;
    /** Replaces the host version cache, for example in tests. */
    taskWorkflows?: TaskWorkflowVersionCache;
  };

/** The host of the process: the server core and the runner parts that the transports reach. */
export type EffectNodeHostCommandRouter = Omit<NodeServerCore, "side" | "closeHostEvents"> & {
  readonly localAttachments: LocalAttachmentPort;
  /** The staged attachments of the runner, for the attachment previews of the transports. */
  readonly localAttachmentService: Pick<LocalAttachmentService, "resolve">;
  /** The terminals of the runner, for the terminal streams of the transports. */
  readonly terminalService: TerminalService;
  readonly browserService: BrowserService;
};
