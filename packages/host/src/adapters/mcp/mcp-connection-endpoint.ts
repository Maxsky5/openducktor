import { type IncomingMessage, STATUS_CODES } from "node:http";
import type { Duplex } from "node:stream";
import { ODT_MCP_SERVER_MODE_ENV } from "@openducktor/contracts";
import { createServer, RelayTransport, toErrorMessage } from "@openducktor/mcp-server";
import { createBridgeFetch } from "./mcp-connection-bridge-fetch";
import {
  BRIDGE_ENDPOINT_NOT_FOUND,
  type BridgeResponder,
  tokenRefusal,
} from "./mcp-host-bridge-request-handler";
import {
  OPENDUCKTOR_MCP_CALLER_BINDING_ID_ENV,
  OPENDUCKTOR_MCP_ENV_VAR_NAMES,
  OPENDUCKTOR_MCP_RUNTIME_SESSION_ID_ENV,
} from "./openducktor-mcp-environment";

const MCP_CONNECTION_PATH = "/mcp";
const MCP_CONNECTION_PROTOCOL = "openducktor-mcp";

/** The variables that a process sends. The bridge knows its own URL and token. */
const SENT_ENV_VAR_NAMES = [
  ...OPENDUCKTOR_MCP_ENV_VAR_NAMES.filter(
    (name) => name !== "ODT_HOST_URL" && name !== "ODT_HOST_TOKEN",
  ),
  OPENDUCKTOR_MCP_RUNTIME_SESSION_ID_ENV,
  OPENDUCKTOR_MCP_CALLER_BINDING_ID_ENV,
  ODT_MCP_SERVER_MODE_ENV,
];

/** `ODT_WORKSPACE_ID` is in the header `x-odt-workspace-id`, percent-encoded. */
const readSentEnvironment = ({ headers }: IncomingMessage) =>
  Object.fromEntries(
    SENT_ENV_VAR_NAMES.flatMap((name) => {
      const value = headers[`x-${name.toLowerCase().replaceAll("_", "-")}`];
      return value === undefined || Array.isArray(value) ? [] : [[name, decodeURIComponent(value)]];
    }),
  );

const refuse = (socket: Duplex, statusCode: number, reason: string): void => {
  socket.end(
    `HTTP/1.1 ${statusCode} ${STATUS_CODES[statusCode]}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${reason}`,
    () => socket.destroy(),
  );
};

/** Runs the MCP server of one process. The server ends with the connection. */
const serveConnection = async (
  request: IncomingMessage,
  socket: Duplex,
  respond: BridgeResponder,
  token: string,
): Promise<void> => {
  const closed = new AbortController();
  socket.once("close", () => closed.abort(new Error("The MCP process closed its connection.")));
  const transport = new RelayTransport(socket);
  const bridgeFetch = createBridgeFetch(respond, closed.signal);
  const server = await createServer(
    {},
    {
      env: {
        ...readSentEnvironment(request),
        ODT_HOST_URL: "http://127.0.0.1",
        ODT_HOST_TOKEN: token,
      },
      fetchImpl: (url, init) => transport.track(() => bridgeFetch(url, init)),
    },
  );
  if (socket.destroyed) return;
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: ${MCP_CONNECTION_PROTOCOL}\r\n\r\n`,
  );
  await server.connect(transport);
};

export type McpConnectionEndpoint = {
  readonly upgrade: (request: IncomingMessage, socket: Duplex, head: Buffer) => void;
  readonly close: () => void;
};

/**
 * Runs the MCP servers of the processes that the runtimes start. Each process opens one connection
 * and copies its standard input and output to it. The environment of the process, which it sends
 * when it connects, fixes the workspace, the tools, and the runtime of the connection. The server
 * finds the calling session as it does in a process of its own.
 */
export const createMcpConnectionEndpoint = (
  respond: BridgeResponder,
  token: string,
): McpConnectionEndpoint => {
  const sockets = new Set<Duplex>();
  return {
    upgrade(request, socket, head) {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.on("error", () => socket.destroy());
      if (
        request.url !== MCP_CONNECTION_PATH ||
        request.headers.upgrade !== MCP_CONNECTION_PROTOCOL
      ) {
        refuse(socket, 404, BRIDGE_ENDPOINT_NOT_FOUND);
        return;
      }
      const refusal = tokenRefusal(request.headers, token);
      if (refusal) {
        refuse(socket, refusal.statusCode, refusal.reason);
        return;
      }
      if (head.length > 0) socket.unshift(head);
      serveConnection(request, socket, respond, token).catch((error) =>
        refuse(socket, 503, toErrorMessage(error)),
      );
    },
    close() {
      for (const socket of sockets) socket.destroy();
    },
  };
};
