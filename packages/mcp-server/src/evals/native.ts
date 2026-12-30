import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { RuntimeKind } from "@openducktor/contracts";
import { z } from "zod";
import { answerHttpRequest } from "../http-transport";
import { createEvalSession } from "./session";
import type { Scenario } from "./scenarios";

export type RuntimeTask = {
  prompt: string;
  instructions: string;
  url: string;
  toolNames: string[];
};

export async function evaluateRuntime(
  scenario: Scenario,
  runtime: RuntimeKind,
  run: (task: RuntimeTask) => Promise<string>,
) {
  const session = await createEvalSession(scenario, runtime);
  const path = "/" + crypto.randomUUID() + "/mcp";
  let listed = false;
  const http = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== path) return new Response(null, { status: 404 });
      if (request.method !== "POST")
        return new Response(null, { status: 405, headers: { Allow: "POST" } });
      const server = new McpServer(
        { name: "openducktor", version: "1" },
        { capabilities: { tools: {} } },
      );
      server.server.setRequestHandler(ListToolsRequestSchema, () => {
        listed = true;
        return { tools: session.tools };
      });
      // MCP does not include the model turn number.
      server.server.setRequestHandler(CallToolRequestSchema, ({ params }) =>
        session.invoke(params.name, JSON.stringify(params.arguments ?? {}), null),
      );
      return answerHttpRequest(server, request, z.json().parse(await request.json()));
    },
  });
  try {
    const answer = await run({
      prompt: scenario.prompt,
      instructions: session.instructions,
      url: new URL(path, http.url).href,
      toolNames: session.tools.map((t) => t.name),
    });
    if (!listed)
      throw new Error(
        runtime + " did not load the evaluation MCP tools. Check the runtime configuration.",
      );
    return { ...session.grade(answer), tokens: null };
  } finally {
    await http.stop(true);
    await session.close();
  }
}
