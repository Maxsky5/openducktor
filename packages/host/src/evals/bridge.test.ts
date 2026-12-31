import { expect, test } from "bun:test";
import {
  knownRuntimeKindSchema,
  ODT_MCP_TOOL_NAMES,
  RUNTIME_HOST_TRAITS_BY_KIND,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createMcpHostBridgeServer } from "../adapters/mcp/mcp-host-bridge-server";
import { callMcp, sendMcpRequest } from "../adapters/mcp/test-support/mcp-http-client";
import { z } from "zod";
import { withMcpBridge, claudeEnv } from "../adapters/mcp/test-support/mcp-bridge";

const launchArgs = z.object({ clientRequestId: z.string() });
const requestSchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("tools/list") }),
  z.object({ method: z.literal("tools/call"), params: z.object({ arguments: launchArgs }) }),
]);
const launchResponse = z.object({
  result: z.object({ structuredContent: z.object({ runId: z.string() }) }),
});
const responseSchema = z.object({
  result: z.object({ tools: z.array(z.object({ name: z.string() })) }),
});

test.each([...knownRuntimeKindSchema.options])(
  "observes the actual tool list and concurrent %s responses",
  async (runtime) => {
    const caller = RUNTIME_HOST_TRAITS_BY_KIND[runtime].mcpCaller;
    const meta = caller.source === "call_meta" ? { [caller.metaKey]: "parent" } : {};
    const env = {
      ...claudeEnv("parent"),
      ODT_RUNTIME_KIND: runtime,
      ODT_RUNTIME_CALLER_BINDING_ID: "parent",
    };
    const calls: string[] = [];
    let tools: string[] = [];
    await withMcpBridge(
      async (url) => {
        await callMcp(url, env, "tools/list");
        await Promise.all(
          ["a", "b"].map((id) =>
            callMcp(url, env, "tools/call", {
              name: "odt_start_subagent",
              _meta: meta,
              arguments: {
                title: "Review",
                clientRequestId: id,
                prompt: "Review client.ts",
                model: { modelId: "atlas", providerId: "p", effort: "high" },
              },
            }),
          ),
        );
      },
      {
        createBridge: (input) =>
          createMcpHostBridgeServer({
            ...input,
            observe: (request) => {
              const message = requestSchema.parse(request);
              if (message.method === "tools/list")
                return (response) => {
                  tools = responseSchema.parse(response).result.tools.map((tool) => tool.name);
                };
              const id = message.params.arguments.clientRequestId;
              return (response) => {
                calls.push(
                  id + "-" + launchResponse.parse(response).result.structuredContent.runId,
                );
              };
            },
          }),
        invokeSessionTool: (_, body) =>
          Effect.succeed({
            returned: "started",
            status: "starting",
            next: "Wait",
            runId: launchArgs.parse(body).clientRequestId,
            subagentId: "worker",
          }),
      },
    );
    expect(tools).toEqual([...ODT_MCP_TOOL_NAMES]);
    expect(calls.sort()).toEqual(["a-a", "b-b"]);
  },
);

test("no successful listing is observed when workspace validation fails", async () => {
  const responses: unknown[] = [];
  await withMcpBridge(
    async (url) => {
      const answer = await sendMcpRequest(url, {
        env: { ...claudeEnv("parent"), ODT_WORKSPACE_ID: "unknown" },
        message: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      });
      expect(answer.status).toBe(503);
    },
    {
      createBridge: (input) =>
        createMcpHostBridgeServer({
          ...input,
          observe: () => (reply) => {
            responses.push(reply);
          },
        }),
    },
  );
  expect(responses).toEqual([]);
});
