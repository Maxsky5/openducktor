import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { odtMcpHeaderName } from "@openducktor/core";
import {
  answerHttpRequest,
  createServer,
  MAX_MCP_MESSAGE_BYTES,
  nextTurn,
  toErrorMessage,
} from "@openducktor/mcp-server";
import { type JSONType, z } from "zod";
import { parseJson } from "../../effect/json";
import { createBridgeFetch } from "./mcp-bridge-fetch";
import { type BridgeResponder, tokenRefusal } from "./mcp-host-bridge-request-handler";
import { MCP_SERVER_VARIABLES } from "./openducktor-mcp-environment";

export const MCP_HTTP_PATH = "/mcp";

type Refusal = { readonly statusCode: number; readonly reason: string };

/** The variables that the session settings of a runtime carry. The bridge knows its own token. */
const readServerVariables = ({ headers }: IncomingMessage) =>
  Object.fromEntries(
    MCP_SERVER_VARIABLES.flatMap((name) => {
      const value = headers[odtMcpHeaderName(name)];
      return value === undefined || Array.isArray(value) ? [] : [[name, decodeURIComponent(value)]];
    }),
  );

/** The request without its body, which the endpoint reads itself. */
const toWebRequest = ({ url, headers }: IncomingMessage): Request =>
  new Request(`http://127.0.0.1${url}`, {
    method: "POST",
    headers: Object.entries(headers).map(([name, value]): [string, string] => [
      name,
      String(value),
    ]),
  });

/** Refuses each request that a browser can send, and each request without the bridge token. */
const refusalOf = (request: IncomingMessage, token: string): Refusal | undefined => {
  if (request.headers.origin !== undefined)
    return { statusCode: 403, reason: "The OpenDucktor MCP endpoint refuses browser requests." };
  if (request.headers.host !== `127.0.0.1:${request.socket.localPort}`)
    return { statusCode: 403, reason: "The OpenDucktor MCP endpoint accepts only 127.0.0.1." };
  const refusal = tokenRefusal(request.headers, token);
  if (refusal) return refusal;
  // The server has no messages of its own, and it keeps no session that a client could end.
  if (request.method !== "POST")
    return { statusCode: 405, reason: "The OpenDucktor MCP endpoint accepts only POST." };
  return undefined;
};

const refuse = (response: ServerResponse, { statusCode, reason }: Refusal): void => {
  response.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    ...(statusCode === 405 && { Allow: "POST" }),
  });
  response.end(reason);
};

const readMessage = async (request: IncomingMessage): Promise<JSONType> => {
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of request) {
    bytes += part.length;
    if (bytes > MAX_MCP_MESSAGE_BYTES)
      throw new Error(
        `An MCP message can have up to ${MAX_MCP_MESSAGE_BYTES / (1024 * 1024)} MiB. Reduce the request content.`,
      );
    parts.push(part);
  }
  // A message can have tens of megabytes, so each step with all of it gets its own turn.
  await nextTurn();
  const text = Buffer.concat(parts).toString("utf8");
  await nextTurn();
  return parseJson(text);
};

/** The requests that start a connection or read the states of the host. */
const checkedRequestSchema = z.object({ method: z.enum(["initialize", "tools/list"]) });

type BridgeFetch = ReturnType<typeof createBridgeFetch>;
/** Binds one bridge to the raw request, before the SDK validates the tool input. */
export type RequestBridge = (message: JSONType, bridge: BridgeFetch) => BridgeFetch;

const answerRequest = async (
  request: IncomingMessage,
  response: ServerResponse,
  respond: BridgeResponder,
  token: string,
  requestBridge?: RequestBridge,
): Promise<void> => {
  const abandoned = new AbortController();
  response.once("close", () => {
    if (!response.writableFinished)
      abandoned.abort(new Error("The runtime closed the request of this MCP call."));
  });
  let message: JSONType;
  try {
    message = await readMessage(request);
  } catch (error) {
    refuse(response, { statusCode: 400, reason: toErrorMessage(error) });
    return;
  }
  await nextTurn();
  const bridge = createBridgeFetch(respond, abandoned.signal);
  const server = await createServer(
    {},
    {
      env: {
        ...readServerVariables(request),
        ODT_HOST_URL: "http://127.0.0.1",
        ODT_HOST_TOKEN: token,
      },
      fetchImpl: requestBridge ? requestBridge(message, bridge) : bridge,
      skipsHostChecks: !checkedRequestSchema.safeParse(message).success,
    },
  );
  try {
    const answer = await answerHttpRequest(server, toWebRequest(request), message);
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    for await (const part of answer.body ?? []) {
      await nextTurn();
      if (!response.write(part)) await once(response, "drain", { signal: abandoned.signal });
    }
    response.end();
  } finally {
    await server.close();
  }
};

/**
 * Serves `/mcp`: the MCP servers of the agent sessions, with the Streamable HTTP transport of the
 * MCP SDK. Each request gets its own server and ends it. The headers of the request, which the
 * runtime takes from the settings of the session, name the workspace, the tools, the runtime, and
 * the calling session. So the host holds nothing for a session: a runtime that ends, a session
 * that closes, or a lost connection leaves nothing to free.
 */
export const createMcpHttpHandler =
  (respond: BridgeResponder, token: string, requestBridge?: RequestBridge) =>
  (request: IncomingMessage, response: ServerResponse): void => {
    const refusal = refusalOf(request, token);
    if (refusal) {
      refuse(response, refusal);
      return;
    }
    answerRequest(request, response, respond, token, requestBridge).catch((error) => {
      if (response.headersSent) response.destroy();
      else refuse(response, { statusCode: 503, reason: toErrorMessage(error) });
    });
  };
