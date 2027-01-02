import { expect, test } from "bun:test";
import { ODT_ROUTINE_TOOL_NAMES } from "@openducktor/contracts";
import {
  connectClientWithEnv,
  MANAGED_TOOLS,
  readToolInputProperties,
  startMockBridge,
  useMcpServerTestLifecycle,
} from "./test-support/mcp-server-harness";

useMcpServerTestLifecycle();

const routineNames = (tools: { name: string }[]) =>
  tools
    .map(({ name }) => name)
    .filter((name) => ODT_ROUTINE_TOOL_NAMES.some((tool) => tool === name));

test("only managed sessions of a supporting runner list the Routine tools", async () => {
  const external = await connectClientWithEnv((await startMockBridge()).url, {});
  expect(routineNames((await external.listTools()).tools)).toEqual([]);
  const managed = { ODT_ALLOWED_TOOLS: MANAGED_TOOLS, ODT_RUNTIME_KIND: "codex" };
  const current = await connectClientWithEnv((await startMockBridge()).url, managed);
  const legacy = await connectClientWithEnv((await startMockBridge({ legacy: true })).url, managed);
  expect(routineNames((await current.listTools()).tools)).toEqual([...ODT_ROUTINE_TOOL_NAMES]);
  expect(routineNames((await legacy.listTools()).tools)).toEqual([]);
});

test("the Routine inputs hide the workspace and need only a name, a prompt, and a schedule", async () => {
  const client = await connectClientWithEnv((await startMockBridge()).url, {
    ODT_ALLOWED_TOOLS: MANAGED_TOOLS,
    ODT_RUNTIME_KIND: "codex",
  });
  const listing = await client.listTools();
  const create = listing.tools.find(({ name }) => name === "odt_create_routine");
  expect(create?.inputSchema.required).toEqual(["name", "prompt", "schedule"]);
  for (const name of ODT_ROUTINE_TOOL_NAMES)
    expect(readToolInputProperties(listing, name)).not.toHaveProperty("workspaceId");
});

test("a Routine change names its caller, and needs either a state or a setting", async () => {
  const bridge = await startMockBridge();
  const client = await connectClientWithEnv(bridge.url, {
    ODT_ALLOWED_TOOLS: MANAGED_TOOLS,
    ODT_RUNTIME_KIND: "codex",
  });
  const call = (args: { state?: string; name?: string }) =>
    client.callTool({
      name: "odt_update_routine",
      arguments: { routineId: "r1", ...args },
      _meta: { threadId: "parent" },
    });
  const requests = bridge.requests.length;
  for (const args of [{}, { state: "paused", name: "A" }])
    expect((await call(args)).isError).toBe(true);
  expect(bridge.requests).toHaveLength(requests);
  await call({ state: "paused" });
  expect(bridge.requests.at(-1)).toEqual({
    url: "/invoke/odt_update_routine",
    body: {
      workspaceId: "repo",
      routineId: "r1",
      state: "paused",
      caller: { runtime: "codex", runtimeSessionId: "parent" },
    },
  });
});
