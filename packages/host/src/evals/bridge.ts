import { z } from "zod";
import type { Scenario } from "@openducktor/mcp-server/src/evals/scenarios";
import { createScenarioRecorder } from "@openducktor/mcp-server/src/evals/recorder";
import { createMcpHostBridgeServer } from "../adapters/mcp/mcp-host-bridge-server";

const messageSchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("tools/list") }),
  z.object({
    method: z.literal("tools/call"),
    params: z.object({ name: z.string(), arguments: z.json().optional() }),
  }),
]);

export function createEvaluationBridge(scenario: Scenario) {
  const recorder = createScenarioRecorder(scenario);
  let listed = false;
  const create: typeof createMcpHostBridgeServer = (input) =>
    createMcpHostBridgeServer({
      ...input,
      requestBridge(message, bridge) {
        const parsed = messageSchema.safeParse(message);
        if (!parsed.success) return bridge;
        if (parsed.data.method === "tools/list") {
          listed = true;
          return bridge;
        }
        const { name, arguments: args } = parsed.data.params;
        const { attempt } = recorder.record(name, JSON.stringify(args ?? {}), null);
        return async (url) => recorder.respond(attempt, url);
      },
    });
  return {
    create,
    grade(answer: string) {
      if (!listed)
        throw new Error(
          "The runtime did not load the evaluation MCP tools. Check the runtime configuration.",
        );
      return { ...recorder.grade(answer), tokens: null };
    },
  };
}
