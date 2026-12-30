import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { scenarios } from "./scenarios";
import { evaluateRuntime } from "./native";

test("grades concurrent native MCP requests with the correct arguments for each caller", async () => {
  const scenario = scenarios[1]!;
  const report = await evaluateRuntime(scenario, "opencode", async ({ url, toolNames }) => {
    const client = new Client({ name: "eval-test", version: "1" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(url)));
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(toolNames);
      await Promise.all(
        scenario.targets.map(({ efforts, modelId, providerId, runtimeKind, runtimeProfileId }, i) =>
          client.callTool({
            name: "odt_start_subagent",
            arguments: {
              title: "Review",
              clientRequestId: String(i),
              prompt: "Review client.ts",
              model: {
                modelId,
                providerId,
                runtimeKind,
                runtimeProfileId,
                effort: efforts[0] ?? null,
              },
            },
          }),
        ),
      );
      return "Started.";
    } finally {
      await client.close();
    }
  });
  expect(report.errors).toEqual([]);
  expect(report.calls.map((c) => c.step)).toEqual([null, null, null]);
  expect(report.firstTry).toBe(true);
});

test("a missing MCP connection cannot pass the no-delegation control", async () => {
  await expect(evaluateRuntime(scenarios[11]!, "claude", async () => "An answer.")).rejects.toThrow(
    "did not load",
  );
});
