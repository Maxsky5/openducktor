import { ODT_HTML_PREVIEW_TOOL_NAME } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  createMcpHostBridgeServer,
  type McpHostBridgeServer,
} from "../../../adapters/mcp/mcp-host-bridge-server";
import type {
  McpHostBridgeService,
  McpHostWorkflowsService,
} from "../../../adapters/mcp/mcp-host-bridge-request-handler";
import type { OpenDucktorMcpBridgeConnection } from "../../../adapters/mcp/openducktor-mcp-environment";
import {
  createServerMcpToolForwarder,
  createServerSavedOwners,
} from "../../../adapters/runner-link/runner-side/server-mcp-tools";
import {
  createServerWorkspaceSettingsReads,
  type RunnerLocalCheckouts,
} from "../../../adapters/runner-link/runner-side/server-reads";
import {
  type CreateCallerChainResolverInput,
  createCallerChainResolver,
} from "../../../application/agent-sessions/caller-chain-resolver";
import { composeManagedCallerResolver } from "../../../application/agent-sessions/managed-caller-resolver";
import { createBrowserCallerResolver } from "../../../application/browser/browser-caller-resolver";
import type { BrowserService } from "../../../application/browser/browser-service-types";
import { createSessionHtmlPreviewPublisher } from "../../../application/html-previews/session-html-preview-publisher";
import type { SessionHtmlPreviewService } from "../../../application/html-previews/session-html-preview-service";
import { executeOdtMcpBrowserTool } from "../../../application/mcp/odt-mcp-bridge-browser-tools";
import { executePublishHtml } from "../../../application/mcp/odt-mcp-bridge-mutation-tools";
import { toForwardedToolCall } from "../../../application/mcp/odt-mcp-tool-forwarding";
import {
  createWorkflowDesignerApprovalLedger,
  type WorkflowDesignerApprovalLedger,
} from "../../../application/mcp/workflows/designer-approval-ledger";
import { createOdtWorkflowsRunnerTools } from "../../../application/mcp/workflows/odt-workflows-bridge-service";
import {
  createWorkflowsMcpReadiness,
  type WorkflowsMcpReadiness,
} from "../../../application/mcp/workflows/workflows-mcp-readiness";
import type { HostError } from "../../../effect/host-errors";
import type { ServerLinkPort } from "../../../ports/server-request-port";
import {
  createStopMcpHostBridgeStep,
  type HostLifecycleLogger,
  writeHostLifecycleLog,
} from "../../host-lifecycle";
import { createMcpBridgeStatusPublisher } from "../shared/runtime-lifecycle-publisher";

/** The discovery file, the logs, and the host events of the MCP host bridge of the runner. */
export type NodeRunnerMcpBridgePorts = {
  /** The discovery file of external MCP clients. A test gives a path in its own folder. */
  discoveryPath: string;
  hostInstanceId: string;
  lifecycleLogger: HostLifecycleLogger;
  /** A bridge that a test or a shell gives instead of the HTTP bridge. */
  configured?: McpHostBridgeServer | undefined;
};

/** The parts of the bridge that the runtimes of the runner use. */
export type NodeRunnerMcpRuntimeParts = {
  /** The address of the bridge, or null while it does not run. */
  readUrl: () => string | null;
  /** OpenCode approval replies record into it. The bridge consumes it. */
  designerApprovals: WorkflowDesignerApprovalLedger;
  /** The bridge records `openducktor_workflows` ready calls. Antigravity waits for them. */
  workflowsReadiness: WorkflowsMcpReadiness;
  /** The connection that the MCP processes of the runtimes of a workspace get. */
  ensureConnection(input: {
    workspaceId: string;
  }): Effect.Effect<OpenDucktorMcpBridgeConnection, HostError>;
};

/**
 * The MCP host bridge of the runner. The runner knows the live sessions, the browser, and the
 * local files, so it reads the caller chain and runs the browser tools and `odt_publish_html`
 * itself. The server owns the tasks, the workflows, and the session records: the runner forwards
 * every other tool, the session tools too, with `mcp.toolInvoke` and reads saved owners with
 * `owner.read`.
 */
export const createMcpBridgeRunnerServices = ({
  link,
  ports,
  settings,
  runnerId,
  liveSessions,
  browser,
  previews,
}: {
  link: Pick<ServerLinkPort, "server" | "publishHostEvent">;
  ports: NodeRunnerMcpBridgePorts;
  /** The checkouts and the path rules of the runner, for the workspace reads of the bridge. */
  settings: RunnerLocalCheckouts;
  runnerId: string;
  /** The live sessions of the runner. The bridge reads them at each tool call. */
  liveSessions: CreateCallerChainResolverInput["liveSessions"];
  browser: Pick<BrowserService, "runAgentTool">;
  previews: Pick<SessionHtmlPreviewService, "publish">;
}) => {
  const designerApprovals = createWorkflowDesignerApprovalLedger();
  const workflowsReadiness = createWorkflowsMcpReadiness();
  const callerChains = createCallerChainResolver({ runnerId, liveSessions });
  const managedCallers = composeManagedCallerResolver(
    callerChains,
    createServerSavedOwners(link.server),
  );
  const local = {
    browserAgentTools: browser,
    browserCallers: createBrowserCallerResolver(managedCallers),
    sessionHtmlPreviews: createSessionHtmlPreviewPublisher(managedCallers, previews),
  };
  const forward = createServerMcpToolForwarder(link.server);
  const workflows = createOdtWorkflowsRunnerTools({
    callerChains,
    designerApprovals,
    workflowsReadiness,
  });
  const bridgeService: McpHostBridgeService = {
    ready: (body) => forward({ toolName: "odt_mcp_ready", workspaceId: null, body, caller: null }),
    listWorkspaces: (body) =>
      forward({ toolName: "odt_list_workspaces", workspaceId: null, body, caller: null }),
    invoke: (toolName, body) =>
      toolName === ODT_HTML_PREVIEW_TOOL_NAME
        ? executePublishHtml(local, body)
        : toForwardedToolCall(callerChains, toolName, body).pipe(Effect.flatMap(forward)),
    invokeBrowserTool: (toolName, body) => executeOdtMcpBrowserTool(local, toolName, body),
    invokeSessionTool: (toolName, body) =>
      toForwardedToolCall(callerChains, toolName, body).pipe(Effect.flatMap(forward)),
  };
  const workflowsService: McpHostWorkflowsService = {
    ready: workflows.ready,
    connected: workflows.connected,
    invoke: (toolName, body) => workflows.prepare(toolName, body).pipe(Effect.flatMap(forward)),
  };
  const bridge =
    ports.configured ??
    createMcpHostBridgeServer({
      bridgeService,
      workflowsService,
      discoveryPath: ports.discoveryPath,
      workspaceSettingsService: createServerWorkspaceSettingsReads(link.server, settings),
      onStatusChanged: createMcpBridgeStatusPublisher(
        { publish: link.publishHostEvent },
        ports.hostInstanceId,
      ),
    });
  return {
    bridge,
    runtimeParts: {
      designerApprovals,
      workflowsReadiness,
      ensureConnection: (input) => bridge.ensureConnection(input),
      readUrl: () => bridge.status().hostUrl,
    } satisfies NodeRunnerMcpRuntimeParts,
    /**
     * Starts the bridge for external clients. A start failure stays visible in the bridge status
     * and blocks only the work that needs the bridge, so the host start goes on.
     */
    start: () =>
      bridge
        .ensureExternalDiscoveryReady()
        .pipe(
          Effect.catch((failure) =>
            writeHostLifecycleLog(
              ports.lifecycleLogger,
              "error",
              `The OpenDucktor MCP host bridge did not start: ${failure.message}`,
            ),
          ),
        ),
    shutdown: () => createStopMcpHostBridgeStep(bridge, ports.lifecycleLogger).run(),
  };
};
