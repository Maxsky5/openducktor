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
    command: ["odt-mcp", "--stdio"] as const,
    environment: { ODT_HOST_URL: "http://127.0.0.1:4321" },
  });

  test("preserves dotted server names in nested mcp_servers alongside managed openducktor keys", async () => {
    const config = await resolveCodexThreadConfig(
      resolveManaged,
      "ws-1",
      ["odt_read_task"],
      false,
      [
        { name: "my.dotted.server", enabled: false },
        { name: "linear", enabled: true },
        { name: "openducktor", enabled: false },
        { name: "openducktor_workflows", enabled: false },
      ],
    );

    expect(config["mcp_servers.openducktor.enabled"]).toBe(true);
    expect(config["mcp_servers.openducktor.required"]).toBe(true);
    expect(config.mcp_servers).toEqual({
      "my.dotted.server": { enabled: false },
      linear: { enabled: true },
    });
  });
});

describe("CodexAppServerAdapter resume and context-usage MCP overrides", () => {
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

  test("retains session MCP overrides during live context-usage reload", async () => {
    const transport = new RecordingTransport("runtime-live", false);
    const { adapter } = createHarness({ transportFactory: () => transport });
    await adapter.resumeSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "ws-1",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: "thread-live-context",
      sessionScope: { kind: "repository", workspaceId: "ws-1" },
      runtimePolicy,
      mcpPlan,
    });

    await adapter.loadLiveSessionContextUsage({
      runtimeId: "runtime-live",
      externalSessionId: "thread-live-context",
    });

    const resumeCalls = transport.calls.filter((call) => call.method === "thread/resume");
    expect(resumeCalls).toHaveLength(2);
    expect(resumeCalls[1]?.params).toMatchObject({
      threadId: "thread-live-context",
      excludeTurns: false,
      config: {
        mcp_servers: {
          github: { enabled: false },
          linear: { enabled: true },
        },
      },
    });
  });
});
