import { test, expect } from "bun:test";
import { ODT_SUBAGENT_TOOL_NAMES } from "@openducktor/contracts";
import {
  connectClientWithEnv,
  MANAGED_TOOLS,
  readToolInputProperties,
  startMockBridge,
  useMcpServerTestLifecycle,
} from "./test-support/mcp-server-harness";

useMcpServerTestLifecycle();

test("an explicitly empty tool list grants no tools", async () => {
  const bridge = await startMockBridge();
  const client = await connectClientWithEnv(bridge.url, {
    ODT_ALLOWED_TOOLS: "",
    ODT_RUNTIME_KIND: "codex",
  });
  expect((await client.listTools()).tools).toEqual([]);
});

test.each([true, false])(
  "adapts task caller fields to the negotiated bridge (legacy=%s)",
  async (legacy) => {
    const bridge = await startMockBridge({ legacy });
    const client = await connectClientWithEnv(bridge.url, {
      ODT_ALLOWED_TOOLS: MANAGED_TOOLS,
      ODT_RUNTIME_KIND: "codex",
    });
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names.includes("odt_start_subagent")).toBe(!legacy);
    const input = { title: "Task", issueType: "task", priority: 1 };
    await client.callTool({
      name: "odt_create_task",
      arguments: input,
      _meta: { threadId: "parent" },
    });
    expect(bridge.requests.at(-1)).toEqual({
      url: "/invoke/odt_create_task",
      body: {
        workspaceId: "repo",
        ...input,
        ...(!legacy && { caller: { runtime: "codex", runtimeSessionId: "parent" } }),
      },
    });
  },
);

const assignment = {
  title: "Review",
  clientRequestId: "once",
  prompt: "  /goal review @file  ",
  model: { runtimeKind: "claude", runtimeProfileId: "team", providerId: "claude", modelId: "opus" },
};

test("managed subagent schemas omit the workspace and exclude model display names at launch", async () => {
  const bridge = await startMockBridge();
  const client = await connectClientWithEnv(bridge.url, {
    ODT_ALLOWED_TOOLS: MANAGED_TOOLS,
    ODT_RUNTIME_KIND: "codex",
  });
  const listing = await client.listTools();
  for (const name of ODT_SUBAGENT_TOOL_NAMES) {
    expect(readToolInputProperties(listing, name)).not.toHaveProperty("workspaceId");
  }
  const { model } = readToolInputProperties(listing, "odt_start_subagent");
  expect(model).toMatchObject({
    additionalProperties: false,
    required: ["providerId", "modelId"],
  });
  expect(model).toHaveProperty(
    "properties.variant.description",
    expect.stringContaining("Required when the model has variants"),
  );
  expect(model).not.toHaveProperty("properties.variants");
  expect(model).not.toHaveProperty("properties.modelName");
  expect(model).not.toHaveProperty("properties.profileName");
});

test("a managed Codex call supplies its thread and the workspace without modifying the assignment", async () => {
  const bridge = await startMockBridge();
  const client = await connectClientWithEnv(bridge.url, {
    ODT_ALLOWED_TOOLS: MANAGED_TOOLS,
    ODT_RUNTIME_KIND: "codex",
  });
  const result = await client.callTool({
    name: "odt_start_subagent",
    arguments: assignment,
    _meta: { threadId: "parent" },
  });
  expect(result.structuredContent).toEqual({
    returned: "started",
    status: "starting",
    runId: "run",
    subagentId: "worker",
  });
  expect(bridge.requests.at(-1)).toEqual({
    url: "/invoke/odt_start_subagent",
    body: {
      ...assignment,
      workspaceId: "repo",
      caller: { runtime: "codex", runtimeSessionId: "parent" },
    },
  });
});

test("the SDK rejects oversized unknown keys with a bounded error before calling the bridge", async () => {
  const bridge = await startMockBridge();
  const client = await connectClientWithEnv(bridge.url, {
    ODT_ALLOWED_TOOLS: MANAGED_TOOLS,
    ODT_RUNTIME_KIND: "codex",
  });
  const key = "🦆".repeat(2000);
  for (const [name, args] of [
    ["odt_list_subagent_models", { [key]: true }],
    ["odt_start_subagent", { ...assignment, model: { ...assignment.model, [key]: true } }],
  ] as const) {
    const reply = await client.callTool({ name, arguments: args, _meta: { threadId: "parent" } });
    expect(reply.isError).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThanOrEqual(4096);
    expect(bridge.requests.some((request) => request.url === "/invoke/" + name)).toBe(false);
  }
});

test("managed callers with no identity cannot delegate or mutate tasks", async () => {
  const bridge = await startMockBridge();
  const client = await connectClientWithEnv(bridge.url, {
    ODT_ALLOWED_TOOLS: MANAGED_TOOLS,
    ODT_RUNTIME_KIND: "codex",
  });
  for (const [name, args] of [
    ["odt_start_subagent", assignment],
    ["odt_create_task", { title: "task", issueType: "task", priority: 1 }],
    ["odt_update_task", { taskId: "a", title: "task" }],
    ["odt_set_pull_request", { taskId: "a", number: 1 }],
  ] as const) {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("threadId");
    expect(bridge.requests.some((request) => request.url === "/invoke/" + name)).toBe(false);
  }
});
