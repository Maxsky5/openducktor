import { expect, test } from "bun:test";
import {
  knownRuntimeKindSchema,
  ODT_MCP_TOOL_NAMES,
  RUNTIME_HOST_TRAITS_BY_KIND,
} from "@openducktor/contracts";
import { scenarios } from "@openducktor/mcp-server/src/evals/scenarios";
import { withMcpBridge, claudeEnv } from "../adapters/mcp/test-support/mcp-bridge";
import { callMcp } from "../adapters/mcp/test-support/mcp-http-client";
import { createEvaluationBridge } from "./bridge";

test.each([...knownRuntimeKindSchema.options])(
  "%s gets the repository tools and concurrent calls keep their own arguments",
  async (runtime) => {
    const scenario = scenarios[1]!;
    const evaluation = createEvaluationBridge(scenario);
    const env = {
      ...claudeEnv("parent"),
      ODT_RUNTIME_KIND: runtime,
      ODT_RUNTIME_CALLER_BINDING_ID: "parent",
    };
    const caller = RUNTIME_HOST_TRAITS_BY_KIND[runtime].mcpCaller;
    const meta = caller.source === "call_meta" ? { [caller.metaKey]: "parent" } : {};
    await withMcpBridge(
      async (url) => {
        const list = await callMcp(url, env, "tools/list");
        expect(Object(list).tools.map((tool: { name: string }) => tool.name)).toEqual([
          ...ODT_MCP_TOOL_NAMES,
        ]);
        await Promise.all(
          scenario.targets.map(
            ({ efforts, runtimeKind, runtimeProfileId, modelId, providerId }, i) =>
              callMcp(url, env, "tools/call", {
                name: "odt_start_subagent",
                _meta: meta,
                arguments: {
                  title: "Review",
                  clientRequestId: String(i),
                  prompt: "Review client.ts",
                  model: {
                    runtimeKind,
                    runtimeProfileId,
                    modelId,
                    providerId,
                    effort: efforts[0] ?? null,
                  },
                },
              }),
          ),
        );
      },
      { createBridge: evaluation.create },
    );
    expect(evaluation.grade("Started.")).toMatchObject({
      passed: true,
      firstTry: true,
      launches: 3,
    });
  },
);
test("the session tool filter is authoritative and rejected calls still count", async () => {
  const evaluation = createEvaluationBridge(scenarios[0]!);
  const env = { ...claudeEnv("parent"), ODT_ALLOWED_TOOLS: "odt_start_subagent" };
  await withMcpBridge(
    async (url) => {
      const list = await callMcp(url, env, "tools/list");
      expect(Object(list).tools.map((tool: { name: string }) => tool.name)).toEqual([
        "odt_start_subagent",
      ]);
      const { efforts: _, modelName: __, profileName: ___, ...model } = scenarios[0]!.targets[0]!;
      expect(
        await callMcp(url, env, "tools/call", {
          name: "odt_start_subagent",
          arguments: {
            title: "Review",
            clientRequestId: "once",
            prompt: "Review client.ts",
            model,
          },
        }),
      ).toMatchObject({ isError: true });
    },
    { createBridge: evaluation.create },
  );
  expect(evaluation.grade("")).toMatchObject({ passed: false, missingEfforts: 1, invalidCalls: 1 });
});
test("a missing MCP connection cannot pass the no-delegation control", () => {
  expect(() => createEvaluationBridge(scenarios[11]!).grade("An answer.")).toThrow("did not load");
});
