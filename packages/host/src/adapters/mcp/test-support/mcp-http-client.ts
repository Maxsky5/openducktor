import { type Agent, type ClientRequest, request, type IncomingHttpHeaders } from "node:http";
import type { JSONType } from "zod";
import { toManagedMcpHttpServer } from "@openducktor/core";

type McpHttpRequest = {
  readonly env: Readonly<Record<string, string>>;
  readonly message?: JSONType;
  readonly method?: string;
  /** Replaces headers. A null value removes one. */
  readonly headers?: Readonly<Record<string, string | null>>;
  readonly agent?: Agent;
  readonly onRequest?: (request: ClientRequest) => void;
};

type McpHttpAnswer = {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly text: string;
};

/** Sends one request to `/mcp`, with the headers that a runtime takes from its session settings. */
export const sendMcpRequest = (
  hostUrl: string,
  { env, message, method = "POST", headers = {}, agent, onRequest }: McpHttpRequest,
): Promise<McpHttpAnswer> =>
  new Promise((resolve, reject) => {
    const server = toManagedMcpHttpServer({
      ...env,
      ODT_HOST_URL: hostUrl,
      ODT_HOST_TOKEN: "token-1",
    });
    const sent = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...server.headers,
      ...headers,
    };
    const outgoing = request(
      server.url,
      {
        method,
        ...(agent && { agent }),
        headers: Object.fromEntries(
          Object.entries(sent).flatMap(([name, value]) => (value === null ? [] : [[name, value]])),
        ),
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (text += chunk));
        response.on("error", reject);
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, text }),
        );
      },
    );
    outgoing.on("error", reject);
    onRequest?.(outgoing);
    outgoing.end(message === undefined ? undefined : JSON.stringify(message));
  });

/** The result of one MCP method. */
export const callMcp = async (
  hostUrl: string,
  env: Readonly<Record<string, string>>,
  method: string,
  params: JSONType = {},
  headers: Readonly<Record<string, string>> = {},
): Promise<JSONType> => {
  const { text } = await sendMcpRequest(hostUrl, {
    env,
    headers,
    message: { jsonrpc: "2.0", id: 1, method, params },
  });
  const data = text.split("\n").find((line) => line.startsWith("data: "));
  if (data === undefined) throw new Error(`The endpoint gave no result: ${text}`);
  return Object(JSON.parse(data.slice("data: ".length))).result;
};
