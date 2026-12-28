import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { JSONType } from "zod";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

/**
 * Answers one HTTP request with a server of its own. Without a session ID, the transport keeps no
 * state after the answer. `streamableHttp.js` of the SDK loads `@hono/node-server`, and this
 * transport does not.
 */
export const answerHttpRequest = async (
  server: McpServer,
  request: Request,
  message: JSONType,
): Promise<Response> => {
  const transport = new WebStandardStreamableHTTPServerTransport();
  await server.connect(transport);
  return transport.handleRequest(request, { parsedBody: message });
};
