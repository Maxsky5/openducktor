import { McpServer, type ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
  ODT_WORKFLOW_DESIGNER_TOOLS,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
  type OdtWorkflowDesignerToolInputs,
  type OdtWorkflowDesignerToolAccess,
  type OdtWorkflowsMcpConnectedInput,
} from "@openducktor/contracts";
import type { z } from "zod";
import packageJson from "../package.json" with { type: "json" };
import { OdtHostBridgeClient, type OdtWorkflowsBridgeBody } from "./host-bridge-client";
import { getListedPlainInputSchema } from "./listed-tool-schema";
import { readRuntimeCaller, type RuntimeCallerResolver } from "./runtime-caller";
import { currentServerProcess, type McpServerProcess } from "./server-process";
import {
  type OdtStoreContext,
  readConfiguredHostToken,
  readConfiguredHostUrl,
  readConfiguredWorkspaceId,
} from "./store-context";
import { toErrorMessage, toToolError, toToolResult } from "./tool-results";

type WorkflowsBridge = Pick<
  OdtHostBridgeClient,
  "workflowsReady" | "workflowsConnected" | "callWorkflowsTool"
>;

type WorkflowsServerOptions = {
  readonly workspaceId: string;
  readonly resolveCaller: RuntimeCallerResolver;
  /**
   * The caller binding in the MCP server settings. After the runtime finished the MCP
   * initialization, the connected call sends it, so the host knows that the server of this session
   * activation is connected. A runtime that names the caller in another way has none.
   */
  readonly connectedCaller: OdtWorkflowsMcpConnectedInput["caller"] | undefined;
  readonly bridge: WorkflowsBridge;
  readonly skipsHostChecks: boolean;
};

/** Read-only tools change nothing. The approval tools change live workflows or shared roles. */
const toolAnnotations = (access: OdtWorkflowDesignerToolAccess) =>
  access === "read"
    ? { readOnlyHint: true }
    : { readOnlyHint: false, destructiveHint: access === "approval" };

const managedOnlyError = (reason: string): Error =>
  new Error(
    `The ${ODT_WORKFLOWS_MCP_SERVER_NAME} MCP server runs only in a Workflow designer session that OpenDucktor starts: ${reason}.`,
  );

/**
 * Reads the startup values of the workflows server. Only a managed Workflow designer session
 * starts it, so it needs the runtime, the workspace, and an explicit host URL.
 */
export const resolveWorkflowsServerStartup = async (
  context: OdtStoreContext,
  { env, fetchImpl, skipsHostChecks = false }: McpServerProcess = currentServerProcess(),
): Promise<WorkflowsServerOptions> => {
  const runtimeCaller = readRuntimeCaller(env);
  if (runtimeCaller === undefined) throw managedOnlyError("ODT_RUNTIME_KIND is not set");
  const workspaceId = readConfiguredWorkspaceId(context, env);
  if (workspaceId === undefined) throw managedOnlyError("ODT_WORKSPACE_ID is not set");
  const hostUrl = readConfiguredHostUrl(context, env);
  if (hostUrl === undefined) throw managedOnlyError("ODT_HOST_URL is not set");
  const bridge = new OdtHostBridgeClient(
    { baseUrl: hostUrl, appToken: await readConfiguredHostToken(context, env) },
    { fetchImpl },
  );
  const { resolveCaller, environmentCaller } = runtimeCaller;
  const connectedCaller =
    environmentCaller && "callerBindingId" in environmentCaller ? environmentCaller : undefined;
  return { workspaceId, resolveCaller, connectedCaller, bridge, skipsHostChecks };
};

/** The `openducktor_workflows` server: the Workflow designer tools and nothing else. */
export const createWorkflowsMcpServer = async ({
  workspaceId,
  resolveCaller,
  connectedCaller,
  bridge,
  skipsHostChecks,
}: WorkflowsServerOptions): Promise<McpServer> => {
  if (!skipsHostChecks) await bridge.workflowsReady();
  const server = new McpServer({
    name: ODT_WORKFLOWS_MCP_SERVER_NAME,
    version: packageJson.version,
  });
  if (connectedCaller) {
    // The runtime sends `notifications/initialized` after its `initialize` request. Without the
    // connected call, the session start times out with its own error, so a failure only logs.
    server.server.oninitialized = () => {
      bridge.workflowsConnected(connectedCaller).catch((error) => {
        // MCP stdio requires stderr for diagnostics.
        console.error(
          `[openducktor-mcp] The ${ODT_WORKFLOWS_MCP_SERVER_NAME} server could not tell the host that it is connected: ${toErrorMessage(error)}`,
        );
      });
    };
  }

  for (const name of ODT_WORKFLOW_DESIGNER_TOOL_NAMES) {
    const tool = ODT_WORKFLOW_DESIGNER_TOOLS[name];
    const handle: ToolCallback<z.ZodTypeAny> = async (input, extra) => {
      try {
        const caller = resolveCaller(extra._meta);
        // SAFETY: the MCP SDK parses the input with the registered tool schema before it calls
        // this handler. The host checks the whole body again.
        const toolInput = input as OdtWorkflowDesignerToolInputs[typeof name];
        // SAFETY: the body is the checked tool input plus the workspace and the caller.
        const body = { ...toolInput, workspaceId, caller } as OdtWorkflowsBridgeBody;
        return toToolResult(await bridge.callWorkflowsTool(name, body));
      } catch (cause) {
        return toToolError(cause);
      }
    };
    server.registerTool<z.ZodTypeAny, z.ZodTypeAny>(
      name,
      { title: name, description: tool.description, inputSchema: tool.input },
      handle,
    );
  }

  const tools = ODT_WORKFLOW_DESIGNER_TOOL_NAMES.map((name) => {
    const tool = ODT_WORKFLOW_DESIGNER_TOOLS[name];
    return {
      name,
      title: name,
      description: tool.description,
      inputSchema: getListedPlainInputSchema(tool.input),
      annotations: toolAnnotations(tool.access),
    };
  });
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  return server;
};
