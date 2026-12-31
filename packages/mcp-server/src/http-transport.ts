import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { JSONType } from "zod";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import {
  type JSONRPCResultResponse,
  type JSONRPCErrorResponse,
  isJSONRPCResultResponse,
  isJSONRPCErrorResponse,
} from "@modelcontextprotocol/sdk/types.js";

type ResponseObserver = (response: JSONRPCResultResponse | JSONRPCErrorResponse) => void;
type Send = WebStandardStreamableHTTPServerTransport["send"];
/** One stateless HTTP request owns its response observer, even when requests share an ID. */
export type McpRequestObserver = (request: JSONType) => ResponseObserver | undefined;

class ObservedTransport extends WebStandardStreamableHTTPServerTransport {
  constructor(private readonly onResponse: ResponseObserver) {
    super();
  }
  override async send(...args: Parameters<Send>) {
    await super.send(...args);
    const [message] = args;
    if (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message))
      this.onResponse(message);
  }
}

/**
 * Answers one HTTP request with a server of its own. Without a session ID, the transport keeps no
 * state after the answer. `streamableHttp.js` of the SDK loads `@hono/node-server`, and this
 * transport does not.
 */
export const answerHttpRequest = async (
  server: McpServer,
  request: Request,
  message: JSONType,
  observe?: McpRequestObserver,
): Promise<Response> => {
  const onResponse = observe?.(message);
  const transport = onResponse
    ? new ObservedTransport(onResponse)
    : new WebStandardStreamableHTTPServerTransport();
  await server.connect(transport);
  return transport.handleRequest(request, { parsedBody: message });
};
