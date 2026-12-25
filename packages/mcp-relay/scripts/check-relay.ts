import { once } from "node:events";
import { statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { mcpRelayFileName } from "../src/index";

const TIME_LIMIT_MS = 10_000;
const END_OF_INPUT = "\x04";
const REQUEST = `${JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "openducktor-package-check", version: "1.0.0" },
  },
})}\n`;
const ANSWER = `${JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  result: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    serverInfo: { name: "openducktor", version: "1.0.0" },
  },
})}\n`;

/** Starts a packaged relay against a small host and completes one MCP initialization. */
export const checkMcpRelay = async (relay: string): Promise<void> => {
  const host = createServer().on("upgrade", (_request, socket) => {
    let received = "";
    socket.on("error", () => socket.destroy());
    socket.on("end", () => socket.destroy());
    socket.on("data", (chunk: Buffer) => {
      received += chunk.toString("utf8");
      if (received === REQUEST) socket.write(ANSWER);
      if (received === REQUEST + END_OF_INPUT) socket.end();
    });
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: openducktor-mcp\r\n\r\n",
    );
  });
  host.listen(0, "127.0.0.1");
  await once(host, "listening");
  try {
    // SAFETY: the host listens on a TCP address, so `address()` returns `AddressInfo`.
    const { port } = host.address() as AddressInfo;
    const child = Bun.spawn([relay], {
      env: {
        ...process.env,
        ODT_HOST_URL: `http://127.0.0.1:${port}`,
        ODT_HOST_TOKEN: "package-check",
      },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      timeout: TIME_LIMIT_MS,
    });
    child.stdin.write(REQUEST);
    const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
    let answer = "";
    while (!answer.endsWith("\n")) {
      const { done, value } = await reader.read();
      if (done) break;
      answer += value;
    }
    child.stdin.end();
    const exitCode = await child.exited;
    if (answer !== ANSWER || exitCode !== 0) {
      const reason = (await new Response(child.stderr).text()).trim();
      throw new Error(
        `The MCP relay did not complete an initialization. Exit code ${exitCode ?? child.signalCode}. ${reason}`,
      );
    }
  } finally {
    host.close();
  }
};

if (import.meta.main) {
  const [target] = process.argv.slice(2);
  if (!target)
    throw new Error("Usage: check-relay.ts <relay, or a directory with released relays>");
  const relay = statSync(target).isDirectory() ? path.join(target, mcpRelayFileName()) : target;
  await checkMcpRelay(path.resolve(relay));
  console.log(`${relay} completed an MCP initialization.`);
}
