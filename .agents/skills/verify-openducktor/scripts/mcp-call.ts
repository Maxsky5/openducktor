// Calls one tool of the OpenDucktor MCP server over stdio and prints its result as JSON.
// Usage: bun mcp-call.ts <entrypoint of packages/openducktor-mcp> <tool> [json-arguments]
// The server starts without a workspace, so workspace tools need "workspaceId" in the arguments.
// The caller sets OPENDUCKTOR_CONFIG_DIR, OPENDUCKTOR_CHANNEL=dev, and OPENDUCKTOR_DEV_INSTANCE.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

// odt_wait_session_reply can wait 30 s in the host (SESSION_WAIT_TIMEOUT_MS), after the server start.
const REPLY_TIMEOUT_MS = 60_000;
const [serverScript, tool, rawArguments = "{}"] = process.argv.slice(2);
if (!serverScript || !tool) {
  console.error("Usage: bun mcp-call.ts <entrypoint of packages/openducktor-mcp> <tool> [json]");
  process.exit(2);
}

let toolArguments: unknown;
try {
  toolArguments = JSON.parse(rawArguments);
} catch (error) {
  console.error(
    `FAIL The tool arguments are not valid JSON: ${(error as Error).message}. Give one JSON object, for example '{"workspaceId":"fairnest"}'.`,
  );
  process.exit(2);
}

const server = spawn(process.execPath, [serverScript], {
  stdio: ["pipe", "pipe", "inherit"],
});
const send = (message: object): void => {
  server.stdin.write(`${JSON.stringify(message)}\n`);
};
const finish = (output: unknown, exitCode: number): void => {
  console.log(JSON.stringify(output, null, 2));
  server.kill();
  process.exit(exitCode);
};

setTimeout(() => {
  console.error(`FAIL ${tool} did not reply within ${REPLY_TIMEOUT_MS / 1000}s`);
  server.kill();
  process.exit(1);
}, REPLY_TIMEOUT_MS).unref();
server.on("exit", (code) => {
  console.error(`FAIL the MCP server exited with code ${code} before ${tool} replied`);
  process.exit(1);
});

createInterface({ input: server.stdout }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === 1) {
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: tool, arguments: toolArguments },
    });
    return;
  }
  if (message.id !== 2) return;
  if (message.error) {
    finish(message.error, 1);
    return;
  }
  const { result } = message;
  finish(result.structuredContent ?? result.content, result.isError ? 1 : 0);
});

send({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "verify-openducktor", version: "1" },
  },
});
