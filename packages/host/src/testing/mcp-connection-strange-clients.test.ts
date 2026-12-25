import { beforeAll, expect, test } from "bun:test";
import { connect, type Socket } from "node:net";
import type { JSONType } from "zod";
import { claudeEnv } from "../adapters/mcp/test-support/mcp-connection-bridge";
import {
  connectMcpProcess,
  initializeMcpProcess,
} from "../adapters/mcp/test-support/mcp-process-connection";
import { startNodeMcpHost } from "./mcp-node-host";

let host: Awaited<ReturnType<typeof startNodeMcpHost>>;

beforeAll(async () => {
  host = await startNodeMcpHost();
}, 30_000);

const line = (message: { id: number; method: string; params: JSONType }) =>
  `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`;
const call = (id: number, query: string) =>
  line({
    id,
    method: "tools/call",
    params: { name: "odt_list_sessions", arguments: { query } },
  });
const initialize = line({
  id: 0,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
});
const head = (extra = "") => {
  const variables = Object.entries(claudeEnv("session-1")).map(
    ([name, value]) => `x-${name.toLowerCase().replaceAll("_", "-")}: ${value}\r\n`,
  );
  return `GET /mcp HTTP/1.1\r\nHost: host\r\nConnection: Upgrade\r\nUpgrade: openducktor-mcp\r\nx-openducktor-app-token: token-1\r\n${variables.join("")}${extra}\r\n`;
};

/** What a client sends, in parts. Each client leaves after each of its parts. */
const CONVERSATIONS: readonly (readonly string[])[] = [
  [head().slice(0, 40), head().slice(40)],
  [head() + initialize + call(1, "hold"), call(2, "echo")],
  [head(), initialize, call(1, "hold") + call(2, "large"), call(3, "large").slice(0, 60)],
  [`${head()}\x04`, call(1, "echo")],
  [head(), "\x00\xff not JSON\n{}\n[]\n", '{"jsonrpc":"2.0","id":{},"method":5}\n'],
  [head("x-odt-allowed-tools: %E0%A4%A\r\n"), initialize],
  [head(`x-large: ${"a".repeat(20_000)}\r\n`), initialize],
];
const LEAVE = {
  end: (socket: Socket) => void socket.end(),
  destroy: (socket: Socket) => void socket.destroy(),
  reset: (socket: Socket) => void socket.resetAndDestroy(),
};
/** How long a client waits before its next part and before it leaves. */
const PAUSES = [
  () => Promise.resolve(),
  () => new Promise<void>((resolve) => setImmediate(resolve)),
  () => Bun.sleep(3),
];

const visit = async (
  port: number,
  parts: readonly string[],
  leave: (socket: Socket) => void,
  pause: () => Promise<void>,
): Promise<void> => {
  const socket = connect({ host: "127.0.0.1", port });
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  socket.on("error", () => socket.destroy());
  socket.resume();
  await new Promise<void>((resolve) => {
    socket.once("connect", resolve);
    socket.once("close", resolve);
  });
  for (const part of parts) {
    if (!socket.destroyed) socket.write(Buffer.from(part, "latin1"));
    await pause();
  }
  leave(socket);
  // A host that keeps a half-closed connection fails the count of the open calls below.
  await Promise.race([closed, Bun.sleep(2_000)]);
  socket.destroy();
};

const visits = CONVERSATIONS.flatMap((parts) =>
  [0, ...parts.keys()].flatMap((count, index) =>
    Object.values(LEAVE).flatMap((leave) =>
      PAUSES.map(
        (pause) => (port: number) =>
          visit(port, parts.slice(0, index === 0 ? 0 : count + 1), leave, pause),
      ),
    ),
  ),
);

// More than 1,000 connections to a real process need more than the default time limit.
test("a host process stays alive with strange MCP clients", async () => {
  const port = Number(new URL(host.url).port);

  for (let index = 0; index < visits.length; index += 20)
    await Promise.all(visits.slice(index, index + 20).map((strange) => strange(port)));
  const many = Array.from({ length: 1_000 }, (_, index) => visits[index % visits.length]);
  await Promise.all(many.map((strange) => strange?.(port)));

  const normal = await connectMcpProcess(host.url, { env: claudeEnv("session-1") });
  await initializeMcpProcess(normal);
  expect((await normal.request(1, "tools/list")).result).toBeDefined();
  normal.kill();
  await normal.ended;
  expect(await host.stop()).toEqual({
    exit: 0,
    errors: "",
    rest: "open calls: 0\n",
  });
}, 30_000);
