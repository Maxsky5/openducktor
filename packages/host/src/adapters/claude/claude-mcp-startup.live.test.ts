import { query, type SlashCommand } from "@anthropic-ai/claude-agent-sdk";
import type { AgentRuntimeCatalogRead } from "@openducktor/core";
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { loadClaudeRuntimeCatalog } from "./claude-agent-sdk-catalog";

const executable = process.env.ODT_LIVE_CLAUDE;

/** A stdio MCP server that connects after a delay and has one prompt. */
const MCP_SERVER = `
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", async (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize") await new Promise((done) => setTimeout(done, 1000));
  const results = {
    initialize: { protocolVersion: params?.protocolVersion, capabilities: { prompts: {} }, serverInfo: { name: "docs", version: "1" } },
    "prompts/list": { prompts: [{ name: "ask", description: "Ask" }] },
  };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result: results[method] ?? {} }) + "\\n");
});
`;

// Claude and its MCP server are real processes, and the server needs one second to connect.
test.skipIf(executable === undefined)(
  "Claude ends the wait for MCP servers with a result, after the prompts of a late server",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "odt-claude-mcp-"));
    const requests: string[] = [];
    const api = createServer((request, response) => {
      requests.push(request.url ?? "");
      response.writeHead(404).end();
    });
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
    try {
      const serverPath = join(home, "docs.mjs");
      await writeFile(serverPath, MCP_SERVER);
      const mcpServers = { docs: { type: "stdio", command: "node", args: [serverPath] } };
      await writeFile(join(home, ".claude.json"), JSON.stringify({ mcpServers }));
      // SAFETY: An HTTP server that listens on a port has an address object.
      const { port } = api.address() as AddressInfo;
      const partial: AgentRuntimeCatalogRead[] = [];
      const complete = await loadClaudeRuntimeCatalog(
        {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "repo",
          runtimeKind: "claude",
          workingDirectory: home,
          onPartialCatalog: (read) => partial.push(read),
        },
        {
          PATH: process.env.PATH,
          HOME: home,
          ANTHROPIC_API_KEY: "test-key",
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        },
        executable!,
        query,
      );
      const triggers = ({ slashCommands }: AgentRuntimeCatalogRead): SlashCommand["name"][] =>
        slashCommands?.status === "available"
          ? slashCommands.catalog.commands.map(({ trigger }) => trigger)
          : [];
      const prompts = triggers(complete).filter((trigger) => trigger.startsWith("docs:ask"));
      expect(prompts).toHaveLength(1);
      expect(partial.map(triggers)).toEqual([
        triggers(complete).filter((trigger) => !prompts.includes(trigger)),
      ]);
      expect(complete.models).toEqual(partial[0]!.models!);
      expect(requests.filter((url) => url.includes("/messages"))).toEqual([]);
    } finally {
      api.close();
      await rm(home, { recursive: true, force: true });
    }
  },
  20_000,
);
