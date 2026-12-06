import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ODT_MCP_SERVER_MODE_ENV, ODT_MCP_WORKFLOWS_SERVER_MODE } from "@openducktor/contracts";
import { createMcpServer } from "./mcp-server";
import { normalizeOptionalInput } from "./path-utils";
import type { OdtStoreContext } from "./store-context";
import { toErrorMessage } from "./tool-results";
import { createWorkflowsMcpServer, resolveWorkflowsServerStartup } from "./workflows-server";

type CliArgs = OdtStoreContext & { server?: string };

const parseCliArgs = (argv: string[]): CliArgs => {
  const next: CliArgs = {};

  for (let index = 0; index < argv.length; index += 1) {
    const current = argv[index];
    if (!current) {
      continue;
    }

    const value = argv[index + 1];
    if (!value) {
      continue;
    }

    if (current === "--workspace-id") {
      next.workspaceId = value;
      index += 1;
      continue;
    }

    if (current === "--host-url") {
      next.hostUrl = value;
      index += 1;
      continue;
    }

    if (current === "--host-token") {
      next.hostToken = value;
      index += 1;
      continue;
    }

    if (current === "--server") {
      next.server = value;
      index += 1;
    }
  }

  return next;
};

/** `--server` or `ODT_MCP_SERVER_MODE` selects the server. Without either, it is `openducktor`. */
const createServer = async ({ server, ...context }: CliArgs): Promise<McpServer> => {
  const mode =
    normalizeOptionalInput(server) ?? normalizeOptionalInput(process.env[ODT_MCP_SERVER_MODE_ENV]);
  if (mode === undefined) return createMcpServer(context);
  if (mode !== ODT_MCP_WORKFLOWS_SERVER_MODE)
    throw new Error(
      `Unknown OpenDucktor MCP server mode '${mode}'. Use '${ODT_MCP_WORKFLOWS_SERVER_MODE}' or leave ${ODT_MCP_SERVER_MODE_ENV} unset.`,
    );
  return createWorkflowsMcpServer(await resolveWorkflowsServerStartup(context));
};

const startMcp = async (args: CliArgs = {}): Promise<void> => {
  const server = await createServer(args);
  const transport = new StdioServerTransport(process.stdin, process.stdout, {
    maxBufferSize: 64 * 1024 * 1024,
  });
  await server.connect(transport);
};

if (import.meta.main) {
  const context = parseCliArgs(process.argv.slice(2));
  void startMcp(context).catch((error) => {
    // MCP stdio requires stderr for diagnostics.
    console.error(`[openducktor-mcp] ${toErrorMessage(error)}`);
    process.exit(1);
  });
}
