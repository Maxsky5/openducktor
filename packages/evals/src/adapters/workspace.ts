import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { EvaluationRuntime } from "@openducktor/host/evaluation";
import type { McpRequestObserver } from "@openducktor/mcp-server";
import { z } from "zod";
import { createScenarioRecorder } from "../subagents/grading";
import { createSimulation } from "../subagents/simulation";
import { evaluationToolNames, type Scenario } from "../subagents/scenarios";

const requestSchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("tools/list") }),
  z.object({
    method: z.literal("tools/call"),
    params: z.object({ name: z.string(), arguments: z.json().optional() }),
  }),
]);
const listing = z.object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) });
function createWorkspaceEvaluation(scenario: Scenario) {
  const recorder = createScenarioRecorder(scenario);
  let loaded = false;
  const observe: McpRequestObserver = (message) => {
    const request = requestSchema.safeParse(message);
    if (!request.success) return;
    if (request.data.method === "tools/list")
      return (response) => {
        const list = listing.safeParse(response);
        if (!list.success) return;
        const names = new Set(list.data.result.tools.map((tool) => tool.name));
        loaded = evaluationToolNames.every((name) => names.has(name));
      };
    const { name, arguments: args } = request.data.params;
    const call = recorder.record(name, JSON.stringify(args ?? {}), null);
    return (response) => {
      if ("error" in response) call.finish({ isError: true, content: response.error });
      else call.finish(CallToolResultSchema.parse(response.result));
    };
  };
  return {
    observe,
    grade({ answer, nativeSubagents }: Awaited<ReturnType<EvaluationRuntime["run"]>>) {
      if (!loaded)
        throw new Error(
          "The runtime did not load the required evaluation tools. Check the MCP connection and session policy.",
        );
      return { ...recorder.grade(answer, nativeSubagents), tokens: null };
    },
  };
}

export async function evaluateWorkspace(scenario: Scenario, runtime: EvaluationRuntime) {
  const sample = createWorkspaceEvaluation(scenario);
  const outcome = await runtime.run({
    prompt: scenario.prompt,
    tools: createSimulation(),
    observe: sample.observe,
  });
  return sample.grade(outcome);
}
