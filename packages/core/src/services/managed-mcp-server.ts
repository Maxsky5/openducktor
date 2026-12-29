import { ODT_MCP_SERVER_MODE_ENV, ODT_MCP_WORKFLOWS_SERVER_MODE } from "@openducktor/contracts";
import type { ManagedMcpServerEnvironment } from "../ports/managed-mcp-server";

/**
 * The environment of the `openducktor_workflows` server of a Workflow designer session. It keeps
 * the workspace binding of the `openducktor` server, drops its tool list, and selects the
 * workflows server mode.
 */
export const toWorkflowsMcpEnvironment = (
  environment: ManagedMcpServerEnvironment,
): ManagedMcpServerEnvironment => {
  const { ODT_ALLOWED_TOOLS: _, ...binding } = environment;
  return { ...binding, [ODT_MCP_SERVER_MODE_ENV]: ODT_MCP_WORKFLOWS_SERVER_MODE };
};

/** The header that carries one variable of a managed MCP server. */
export const odtMcpHeaderName = (variable: string): string =>
  `x-${variable.toLowerCase().replaceAll("_", "-")}`;

/**
 * The Streamable HTTP endpoint of a managed MCP server, with the headers that select the server
 * and its caller. The headers hold the bridge token, so a runtime must never get them on a
 * command line or in a URL.
 */
export const toManagedMcpHttpServer = ({
  ODT_HOST_URL: hostUrl,
  ODT_HOST_TOKEN: token,
  ...variables
}: ManagedMcpServerEnvironment) => {
  const headers = new Map([["x-openducktor-app-token", token]]);
  for (const [name, value] of Object.entries(variables))
    headers.set(odtMcpHeaderName(name), encodeURIComponent(value));
  return { url: `${hostUrl}/mcp`, headers: Object.fromEntries(headers) };
};
