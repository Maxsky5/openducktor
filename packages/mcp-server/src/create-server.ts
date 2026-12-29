import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ODT_MCP_SERVER_MODE_ENV, ODT_MCP_WORKFLOWS_SERVER_MODE } from "@openducktor/contracts";
import { createMcpServer } from "./mcp-server";
import { normalizeOptionalInput } from "./path-utils";
import { currentServerProcess, type McpServerProcess } from "./server-process";
import type { OdtStoreContext } from "./store-context";
import { createWorkflowsMcpServer, resolveWorkflowsServerStartup } from "./workflows-server";

/** `server` or `ODT_MCP_SERVER_MODE` selects the server. Without either, it is `openducktor`. */
export const createServer = async (
  { server, ...context }: OdtStoreContext & { server?: string } = {},
  serverProcess: McpServerProcess = currentServerProcess(),
): Promise<McpServer> => {
  const mode =
    normalizeOptionalInput(server) ??
    normalizeOptionalInput(serverProcess.env[ODT_MCP_SERVER_MODE_ENV]);
  if (mode === undefined) return createMcpServer(context, {}, serverProcess);
  if (mode !== ODT_MCP_WORKFLOWS_SERVER_MODE)
    throw new Error(
      `Unknown OpenDucktor MCP server mode '${mode}'. Use '${ODT_MCP_WORKFLOWS_SERVER_MODE}' or leave ${ODT_MCP_SERVER_MODE_ENV} unset.`,
    );
  return createWorkflowsMcpServer(await resolveWorkflowsServerStartup(context, serverProcess));
};
