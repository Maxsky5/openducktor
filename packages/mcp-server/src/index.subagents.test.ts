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
  model: {
    runtimeKind: "claude",
    runtimeProfileId: "team",
    providerId: "claude",
    modelId: "opus",
    effort: "high",
  },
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
  const search = listing.tools.find((tool) => tool.name === "odt_list_subagent_models");
  expect(search?.description).toContain("Never verify a complete model mention");
  expect(search?.outputSchema?.properties?.next).toEqual({ type: "string" });
  const status = listing.tools.find((tool) => tool.name === "odt_get_subagent");
  for (const key of ["startedAt", "endedAt"]) {
    expect(status?.outputSchema?.properties?.[key]).toEqual({
      type: "string",
      description: "ISO 8601 timestamp",
    });
  }
  const launch = listing.tools.find((tool) => tool.name === "odt_start_subagent");
  expect(launch?.inputSchema.additionalProperties).toBe(false);
  const { model } = readToolInputProperties(listing, "odt_start_subagent");
  expect(model).toMatchObject({
    description: expect.stringContaining("Replace efforts with effort"),
    additionalProperties: false,
    required: ["providerId", "modelId", "effort"],
  });
  expect(model).toHaveProperty(
    "properties.effort.description",
    expect.stringContaining("Choose one value"),
  );
  expect(model).toHaveProperty("properties.effort.type", ["string", "null"]);
  expect(model).toHaveProperty(
    "properties.effort.description",
    expect.stringContaining("report it as unavailable"),
  );
  expect(model).not.toHaveProperty("properties.variant");
  expect(model).not.toHaveProperty("properties.efforts");
  const { effort, ...target } = assignment.model;
  for (const selection of [
    target,
    { ...target, variant: effort },
    { ...target, efforts: [effort] },
    { ...target, effort: " " },
  ]) {
    const reply = await client.callTool({
      name: "odt_start_subagent",
      arguments: { ...assignment, model: selection },
      _meta: { threadId: "parent" },
    });
    expect(reply.isError).toBe(true);
  }
  expect(bridge.requests.some((r) => r.url.endsWith("/odt_start_subagent"))).toBe(false);
  expect(model).not.toHaveProperty("properties.modelName");
  expect(model).not.toHaveProperty("properties.profileName");
});

test("only OpenCode receives instructions about execute, regardless of listing order", async () => {
  const bridge = await startMockBridge();
  for (const runtime of ["codex", "opencode", "codex"]) {
    const client = await connectClientWithEnv(bridge.url, {
      ODT_ALLOWED_TOOLS: MANAGED_TOOLS,
      ODT_RUNTIME_KIND: runtime,
    });
    const tool = (await client.listTools()).tools.find((t) => t.name === "odt_start_subagent");
    expect(tool?.description?.includes("outside execute")).toBe(runtime === "opencode");
  }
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
    next: "Continue other work.",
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
