import { AsyncLocalStorage } from "node:async_hooks";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  MODEL_DELEGATION_GUIDANCE,
  ODT_SUBAGENT_TOOL_NAMES,
  SUBAGENT_QUESTION_GUIDANCE,
} from "@openducktor/contracts";
import { createMcpServer } from "../mcp-server";
import type { Scenario } from "./scenarios";
import { createScenarioRecorder } from "./recorder";

const names = [
  ...ODT_SUBAGENT_TOOL_NAMES,
  "odt_send_session_message",
  "odt_wait_session_reply",
  "odt_read_session",
];

export async function createEvalSession(scenario: Scenario) {
  const recorder = createScenarioRecorder(scenario);
  const active = new AsyncLocalStorage<ReturnType<typeof recorder.record>["attempt"]>();
  const server = await createMcpServer(
    { hostUrl: "http://eval.invalid", workspaceId: "demo", forbidWorkspaceIdInput: true },
    {
      env: {
        ODT_RUNTIME_KIND: "codex",
        ODT_RUNTIME_SESSION_ID: "parent",
        ODT_RUNTIME_CALLER_BINDING_ID: "parent",
        ODT_ALLOWED_TOOLS: names.join(","),
      },
      skipsHostChecks: true,
      fetchImpl: async (url) => {
        const attempt = active.getStore();
        if (!attempt) throw new Error("Missing evaluation call.");
        return recorder.respond(attempt, url);
      },
    },
  );
  const client = new Client({ name: "subagent-eval", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await server.connect(right);
  await client.connect(left);
  const { tools } = await client.listTools();
  const instructions = [MODEL_DELEGATION_GUIDANCE, SUBAGENT_QUESTION_GUIDANCE].join("\n");
  return {
    request: {
      messages: [
        {
          role: "system",
          content: instructions,
        },
        { role: "user", content: scenario.prompt },
      ],
      tools: tools.map(({ name, description, inputSchema }) => ({
        type: "function",
        function: { name, description, parameters: inputSchema },
      })),
    },
    async call(name: string, raw: string, step = 0) {
      const { attempt, args } = recorder.record(name, raw, step);
      if (!args) return attempt.error!;
      const reply = await active.run(attempt, () =>
        client.callTool({ name, arguments: args, _meta: { threadId: "parent" } }),
      );
      if (reply.isError) attempt.error = JSON.stringify(reply.structuredContent ?? reply.content);
      return JSON.stringify(reply.structuredContent ?? reply.content);
    },
    grade: recorder.grade,
    async close() {
      await client.close();
      await server.close();
    },
  };
}
