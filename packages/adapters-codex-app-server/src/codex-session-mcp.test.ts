import { describe, expect, test } from "bun:test";
import {
  createHarness,
  defaultCodexEffectivePolicy,
  RecordingTransport,
  TEST_RUNNER_ID,
} from "./codex-app-server-adapter.test-harness";
import { resolveCodexThreadConfig } from "./codex-managed-mcp";

describe("resolveCodexThreadConfig per-session MCP overrides", () => {
  const resolveManaged = async () => ({
    environment: { ODT_HOST_URL: "http://127.0.0.1:4321", ODT_HOST_TOKEN: "token-1" },
  });

  test("sends a single table so dotted server names cannot overwrite the managed server", async () => {
    const config = await resolveCodexThreadConfig(
      resolveManaged,
      "ws-1",
      ["odt_read_task"],
      "session",
      [
        { name: "my.dotted.server", enabled: false },
        { name: "linear", enabled: true },
        { name: "openducktor", enabled: false },
        { name: "openducktor_workflows", enabled: false },
      ],
    );

    expect(Object.keys(config)).toEqual(["mcp_servers"]);
    expect(config.mcp_servers).toEqual({
      openducktor: expect.objectContaining({
        enabled: true,
        required: true,
        tool_timeout_sec: 604800,
        url: "http://127.0.0.1:4321/mcp",
        http_headers: { "x-openducktor-app-token": "token-1" },
      }),
      "my.dotted.server": { enabled: false },
      linear: { enabled: true },
    });
  });
});

describe("CodexAppServerAdapter resume MCP overrides", () => {
  const runtimePolicy = { kind: "codex" as const, policy: defaultCodexEffectivePolicy() };
  const mcpPlan = {
    onRuntimeFailure: "notice" as const,
    overrides: [
      { name: "github", enabled: false, definition: null },
      { name: "linear", enabled: true, definition: null },
    ],
  };

  test.each([
    [
      "cold workspace session resume (preserveNativeSettings)",
      "thread-cold-repo",
      { kind: "repository" as const, workspaceId: "ws-1" },
    ],
    [
      "cold model-less workflow resume",
      "thread-cold-workflow",
      { kind: "workflow" as const, workspaceId: "ws-1", taskId: "task-1", role: "build" as const },
    ],
  ])("applies mcpPlan overrides on %s", async (_label, threadId, sessionScope) => {
    const transport = new RecordingTransport("runtime-live", false);
    const { adapter } = createHarness({ transportFactory: () => transport });
    await adapter.resumeSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "ws-1",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: threadId,
      sessionScope,
      runtimePolicy,
      systemPrompt: "Prompt",
      mcpPlan,
    });

    const resumeCall = transport.calls.find((call) => call.method === "thread/resume");
    expect(resumeCall?.params).toMatchObject({
      threadId,
      config: {
        mcp_servers: {
          github: { enabled: false },
          linear: { enabled: true },
        },
      },
    });
  });
});
