import type { McpBridgeDiscoveryMode } from "../../adapters/mcp/mcp-bridge-discovery-file";
import {
  createMcpHostBridgeServer,
  type McpHostBridgeServer,
  resolveMcpBridgeDiscoveryPath,
} from "../../adapters/mcp/mcp-host-bridge-server";
import { createOdtMcpBridgeService } from "../../application/mcp/odt-mcp-bridge-service";
import type { WorkflowDesignerApprovalLedger } from "../../application/mcp/workflows/designer-approval-ledger";
import { createOdtWorkflowsBridgeService } from "../../application/mcp/workflows/odt-workflows-bridge-service";
import type { OdtWorkflowsLibrary } from "../../application/mcp/workflows/odt-workflows-tool-types";
import type { WorkflowsMcpReadiness } from "../../application/mcp/workflows/workflows-mcp-readiness";
import type { WorkspaceSettingsService } from "../../application/workspaces/workspace-settings-service";
import type { HostEventBusPort } from "../../events/host-event-bus";
import { createMcpBridgeStatusPublisher } from "./runtime-lifecycle-publisher";

/** The MCP host bridge that serves the ODT tools and the Workflow designer tools of every workspace. */
export const createNodeMcpHostBridge = ({
  workflows,
  discoveryMode,
  eventBus,
  hostInstanceId,
  startupEnv,
  ...bridge
}: Parameters<typeof createOdtMcpBridgeService>[0] & {
  /**
   * The library, the one-time approvals that the OpenCode runtime records, and the ready calls
   * that the Antigravity runtime waits for.
   */
  workflows: {
    workflowLibrary: OdtWorkflowsLibrary;
    designerApprovals: WorkflowDesignerApprovalLedger;
    workflowsReadiness: WorkflowsMcpReadiness;
  };
  workspaceSettingsService: WorkspaceSettingsService;
  discoveryMode: McpBridgeDiscoveryMode;
  eventBus: HostEventBusPort | undefined;
  hostInstanceId: string;
  startupEnv: NodeJS.ProcessEnv;
}): McpHostBridgeServer =>
  createMcpHostBridgeServer({
    bridgeService: createOdtMcpBridgeService(bridge),
    workflowsService: createOdtWorkflowsBridgeService({
      ...workflows,
      workspaceSettingsService: bridge.workspaceSettingsService,
      managedCallers: bridge.managedCallers,
    }),
    discoveryPath: resolveMcpBridgeDiscoveryPath(discoveryMode, startupEnv),
    workspaceSettingsService: bridge.workspaceSettingsService,
    onStatusChanged: eventBus ? createMcpBridgeStatusPublisher(eventBus, hostInstanceId) : () => {},
  });
