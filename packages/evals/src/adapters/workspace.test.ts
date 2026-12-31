import { expect, test } from "bun:test";
import { ODT_MCP_TOOL_NAMES } from "@openducktor/contracts";
import { scenarios } from "../subagents/scenarios";
import { evaluateWorkspace } from "./workspace";

const list = { method: "tools/list" };
const envelope = { jsonrpc: "2.0" as const, id: 1 };
const tools = ODT_MCP_TOOL_NAMES.map((name) => ({ name }));

test.each(["missing", "failed", "filtered"])(
  "a %s listing cannot pass the control",
  async (kind) => {
    await expect(
      evaluateWorkspace(scenarios[11]!, {
        model: "fixture",
        async run({ observe }) {
          const receive = observe(list);
          if (kind === "failed")
            receive?.({ ...envelope, error: { code: -32603, message: "unavailable" } });
          if (kind === "filtered")
            receive?.({
              ...envelope,
              result: { tools: tools.filter((t) => t.name !== "odt_start_subagent") },
            });
          return "Answer.";
        },
      }),
    ).rejects.toThrow("did not load");
  },
);

test.each([true, false])(
  "workspace timing is unmeasured with rejected call = %s",
  async (reject) => {
    const scenario = scenarios[1]!;
    const result = await evaluateWorkspace(scenario, {
      model: "fixture",
      async run({ observe, tools: fixture }) {
        observe(list)?.({ ...envelope, result: { tools } });
        if (reject) {
          const rejected = observe({
            method: "tools/call",
            params: { name: "odt_start_subagent", arguments: { model: { modelId: "atlas" } } },
          });
          rejected?.({
            ...envelope,
            result: { isError: true, content: [{ type: "text", text: "Missing effort" }] },
          });
        }
        for (const [i, entry] of scenario.targets.entries()) {
          const { efforts, modelName: _, profileName: __, ...target } = entry;
          const args = {
            title: "Review",
            clientRequestId: String(i),
            prompt: "Review client.ts",
            model: { ...target, effort: efforts[0] ?? null },
          };
          const complete = observe({
            method: "tools/call",
            params: { name: "odt_start_subagent", arguments: args },
          });
          complete?.({
            ...envelope,
            result: { structuredContent: fixture.launch(args), content: [] },
          });
        }
        return "Started.";
      },
    });
    expect(result).toMatchObject({
      parallelism: "unmeasured",
      missingEfforts: Number(reject),
      launches: scenario.targets.length + Number(reject),
      invalidCalls: Number(reject),
      passed: !reject,
    });
  },
);
