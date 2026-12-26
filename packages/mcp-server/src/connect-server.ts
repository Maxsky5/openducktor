import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

export const MAX_MCP_MESSAGE_BYTES = 64 * 1024 * 1024;

/** Connects a server to the standard input and output of its process. */
export const connectServer = (server: McpServer): Promise<void> =>
  server.connect(
    new StdioServerTransport(process.stdin, process.stdout, {
      maxBufferSize: MAX_MCP_MESSAGE_BYTES,
    }),
  );
