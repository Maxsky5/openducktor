import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { ODT_SUBAGENT_TOOL_SCHEMAS, SendSessionMessageInputSchema } from "@openducktor/contracts";
import { createSimulation } from "../subagents/simulation";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MODEL_DELEGATION_GUIDANCE, SUBAGENT_QUESTION_GUIDANCE } from "@openducktor/contracts";
import { createServer } from "@openducktor/mcp-server";
import { evaluationToolNames, type Scenario } from "../subagents/scenarios";
import { createScenarioRecorder } from "../subagents/grading";

export async function createEvalSession(scenario: Scenario) {
  const recorder = createScenarioRecorder(scenario);
  const simulation = createSimulation();
  const server = await createServer(
    { hostUrl: "http://eval.invalid", workspaceId: "demo", forbidWorkspaceIdInput: true },
    {
      env: {
        ODT_RUNTIME_KIND: "codex",
        ODT_RUNTIME_SESSION_ID: "parent",
        ODT_RUNTIME_CALLER_BINDING_ID: "parent",
        ODT_ALLOWED_TOOLS: evaluationToolNames.join(","),
      },
      skipsHostChecks: true,
      fetchImpl: async (url, init) => {
        const { caller: _, ...args } = JSON.parse(String(init.body));
        switch (new URL(url).pathname) {
          case "/invoke/odt_list_subagent_models":
            return Response.json(
              simulation.search(ODT_SUBAGENT_TOOL_SCHEMAS.odt_list_subagent_models.parse(args)),
            );
          case "/invoke/odt_start_subagent":
            return Response.json(
              simulation.launch(ODT_SUBAGENT_TOOL_SCHEMAS.odt_start_subagent.parse(args)),
            );
          case "/invoke/odt_send_session_message":
            return Response.json(simulation.send(SendSessionMessageInputSchema.parse(args)));
          default:
            throw new Error("Unexpected tool.");
        }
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
      const { finish, args } = recorder.record(name, raw, step);
      if (!args) return "Invalid JSON arguments.";
      const reply = await client.callTool({ name, arguments: args, _meta: { threadId: "parent" } });
      finish(CallToolResultSchema.parse(reply));
      return JSON.stringify(reply.structuredContent ?? reply.content);
    },
    grade: recorder.grade,
    async close() {
      await client.close();
      await server.close();
    },
  };
}
