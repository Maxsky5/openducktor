import { connect, type Socket } from "node:net";
import type { JSONType } from "zod";

type McpReply = { readonly id: number; readonly result?: JSONType; readonly error?: JSONType };

type McpProcessOptions = {
  readonly env: Readonly<Record<string, string>>;
  readonly token?: string | null;
  readonly path?: string;
  readonly protocol?: string;
  readonly onConnect?: (socket: Socket) => void;
};

/** Connects to the bridge as the program that a runtime starts. */
export const connectMcpProcess = async (
  hostUrl: string,
  {
    env,
    token = "token-1",
    path = "/mcp",
    protocol = "openducktor-mcp",
    onConnect,
  }: McpProcessOptions,
) => {
  const { host, port } = new URL(hostUrl);
  const socket = connect({ host: "127.0.0.1", port: Number(port), allowHalfOpen: true });
  const headers = Object.entries(env).map(
    ([name, value]) =>
      `x-${name.toLowerCase().replaceAll("_", "-")}: ${encodeURIComponent(value)}\r\n`,
  );
  if (token !== null) headers.push(`x-openducktor-app-token: ${token}\r\n`);
  socket.write(
    `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: ${protocol}\r\n${headers.join("")}\r\n`,
  );

  onConnect?.(socket);

  let received = "";
  let head: string | undefined;
  const replies = new Map<number, McpReply>();
  const waiting = new Set<() => void>();
  const ended = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  let isEnded = false;
  const wake = () => {
    for (const check of waiting) check();
  };
  socket.setEncoding("utf8");
  socket.on("error", () => socket.destroy());
  socket.on("end", () => socket.end());
  socket.on("close", () => {
    isEnded = true;
    wake();
  });
  socket.on("data", (chunk: string) => {
    // The host returns the end of the input while calls are open.
    received += chunk.replaceAll("\x04", "");
    if (head === undefined) {
      const end = received.indexOf("\r\n\r\n");
      if (end < 0) return;
      head = received.slice(0, end);
      received = received.slice(end + 4);
    }
    if (head.startsWith("HTTP/1.1 101")) {
      const lines = received.split("\n");
      received = lines.pop() ?? "";
      for (const line of lines) {
        const reply: McpReply = JSON.parse(line);
        replies.set(reply.id, reply);
      }
    }
    wake();
  });
  const until = <Value>(read: () => Value | undefined): Promise<Value> =>
    new Promise((resolve, reject) => {
      const check = () => {
        const value = read();
        if (value === undefined && !isEnded) return;
        waiting.delete(check);
        if (value === undefined) reject(new Error("The host closed the connection."));
        else resolve(value);
      };
      waiting.add(check);
      check();
    });

  const status = Number((await until(() => head)).split(" ")[1]);
  const send = (message: JSONType) =>
    socket.write(`${JSON.stringify({ jsonrpc: "2.0", ...Object(message) })}\n`);
  return {
    status,
    ended,
    write: (bytes: string | Uint8Array) => socket.write(bytes),
    send,
    reply: (id: number) => until(() => replies.get(id)),
    request: (id: number, method: string, params: JSONType = {}) => {
      send({ id, method, params });
      return until(() => replies.get(id));
    },
    /** The process answers its open calls, then it exits. */
    endInput: () => socket.write(Buffer.from([0x04])),
    /** The process is gone. */
    kill: () => socket.destroy(),
    /** The text of a refused connection. */
    refusal: async () => {
      await ended;
      return received;
    },
  };
};

export type McpProcessConnection = Awaited<ReturnType<typeof connectMcpProcess>>;

export const initializeMcpProcess = async (connection: McpProcessConnection): Promise<void> => {
  await connection.request(0, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  connection.send({ method: "notifications/initialized" });
};
