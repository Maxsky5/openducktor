import { expect, test } from "bun:test";
import type { RuntimeSessionScope } from "@openducktor/contracts";
import {
  codexStartSessionInput,
  codexTurnFixture,
  codexSessionRuntimeRef,
  createHarness,
  defaultCodexEffectivePolicy,
  RecordingTransport,
} from "./codex-app-server-adapter.test-harness";
import type { CodexJsonRpcRequest } from "./types";

const sessionScope: RuntimeSessionScope = {
  kind: "repository",
  workspaceId: "repo",
  subagent: {
    subagentId: "worker",
    binding: {
      rolePolicy: { readOnly: true, tools: ["odt_get_subagent"] },
      mcpTools: ["odt_get_subagent"],
      native: [{ kind: "codex", policy: defaultCodexEffectivePolicy() }],
    },
  },
};
class RestrictedTransport extends RecordingTransport {
  override async request(input: CodexJsonRpcRequest) {
    const response = await super.request(input);
    if (input.method !== "thread/start" && input.method !== "thread/resume") return response;
    return {
      ...response,
      approvalPolicy: "never",
      sandbox: { type: "readOnly", networkAccess: false },
    };
  }
}

const fullAccess = {
  ...defaultCodexEffectivePolicy(),
  sandboxMode: "danger-full-access" as const,
  approvalPolicy: "on-request" as const,
  approvalsReviewer: "user" as const,
};
const delegatedScope: RuntimeSessionScope = {
  ...sessionScope,
  subagent: {
    subagentId: "worker",
    binding: {
      ...sessionScope.subagent!.binding,
      rolePolicy: { tools: ["odt_get_subagent"], readOnly: false },
      native: [{ kind: "codex", policy: fullAccess }],
    },
  },
};
class FullTransport extends RecordingTransport {
  override async request(input: CodexJsonRpcRequest) {
    const response = await super.request(input);
    if (input.method !== "thread/start" && input.method !== "thread/resume") return response;
    return { ...response, sandbox: { type: "dangerFullAccess" } };
  }
}
const fullSession = () =>
  codexStartSessionInput({
    sessionScope: delegatedScope,
    runtimePolicy: { kind: "codex", policy: fullAccess },
  });

test("a writable child uses its own approval settings even with an older binding", async () => {
  const transport = new FullTransport("runtime-live", false);
  const { adapter } = createHarness({ transportFactory: () => transport });
  await adapter.startSession({
    ...fullSession(),
    runtimePolicy: {
      kind: "codex",
      policy: {
        ...fullAccess,
        approvalPolicy: "never",
        approvalsReviewer: "auto_review",
        approvalsReviewerApplies: false,
      },
    },
  });
  expect(transport.calls.find((c) => c.method === "thread/start")?.params).toMatchObject({
    approvalPolicy: "never",
    approvalsReviewer: "auto_review",
  });
});
test("concurrent opens of the same delegated session reuse the verified Codex thread", async () => {
  const transport = new RestrictedTransport("runtime-live", false);
  const { adapter } = createHarness({ transportFactory: () => transport });
  const input = codexSessionRuntimeRef("thread-idle", { sessionScope });
  await Promise.all([adapter.resumeSession(input), adapter.resumeSession(input)]);
  expect(transport.calls.filter((call) => call.method === "thread/resume")).toHaveLength(1);
});

test("a local child must accept a narrowed sandbox before reuse", async () => {
  const transport = new FullTransport("runtime-live", false);
  const { adapter } = createHarness({ transportFactory: () => transport });
  const started = await adapter.startSession(fullSession());
  await expect(
    adapter.resumeSession({
      ...fullSession(),
      externalSessionId: started.externalSessionId,
      sessionScope,
    }),
  ).rejects.toThrow("read-only");
});
test("a writable child can use a model with its own configured automatic reviewer", async () => {
  const transport = new FullTransport("runtime-live", false);
  const { adapter } = createHarness({ transportFactory: () => transport });
  const started = await adapter.startSession(fullSession());
  transport.autoReview = { requiredOnModels: ["gpt-5"] };
  await expect(
    adapter.updateSessionModel({
      ...codexSessionRuntimeRef(started.externalSessionId),
      model: { providerId: "openai", modelId: "gpt-5", variant: "high" },
    }),
  ).resolves.toBeUndefined();
});

test("a parent contributes its negotiated thread policy even when the profile requests writes", async () => {
  const transport = new RestrictedTransport("runtime-live", false);
  const { adapter } = createHarness({ transportFactory: () => transport });
  const input = codexStartSessionInput();
  const started = await adapter.startSession(input);
  const ref = codexSessionRuntimeRef(started.externalSessionId);
  expect(adapter.isThreadReadOnly(ref)).toBe(true);
  expect(() => adapter.isThreadReadOnly({ ...ref, workingDirectory: "/other" })).toThrow(
    "registered session",
  );
});

test("a custom permission profile also reports the effective read-only status", async () => {
  class CustomProfile extends RestrictedTransport {
    override async request(input: CodexJsonRpcRequest) {
      const result = await super.request(input);
      return input.method === "thread/start"
        ? { ...result, activePermissionProfile: { id: "local", extends: ":workspace" } }
        : result;
    }
  }
  const { adapter } = createHarness({
    transportFactory: () => new CustomProfile("runtime-live", false),
  });
  const started = await adapter.startSession(codexStartSessionInput());
  expect(adapter.isThreadReadOnly(codexSessionRuntimeRef(started.externalSessionId))).toBe(true);
});

test.each([
  ["requirements", { featureRequirements: { skill_mcp_dependency_install: true } }],
  [
    "a legacy layer",
    {
      configLayers: [
        {
          name: { type: "legacyManagedConfigTomlFromFile" },
          config: { features: { skill_mcp_dependency_install: true } },
        },
      ],
    },
  ],
] as const)(
  "rejects delegated threads when %s force skill dependency installation",
  async (_, policy) => {
    const transport = new RestrictedTransport("runtime-live", false);
    Object.assign(transport, policy);
    const { adapter } = createHarness({ transportFactory: () => transport });
    await expect(adapter.startSession(codexStartSessionInput({ sessionScope }))).rejects.toThrow(
      "skill_mcp_dependency_install",
    );
    expect(transport.calls.some((call) => call.method === "thread/start")).toBe(false);
  },
);

test("delegated Codex sessions enforce the original tool list and read-only sandbox on the next turn", async () => {
  const transport = new RestrictedTransport("runtime-live", false);
  transport.featureRequirements = { current_time_reminder: true };
  transport.configuredMcpServers = { "other.server": { enabled: true } };
  const { adapter } = createHarness({ transportFactory: () => transport });
  const started = await adapter.startSession(codexStartSessionInput({ sessionScope }));
  const start = transport.calls.find((call) => call.method === "thread/start");
  const options = start?.method === "thread/start" ? start.params : null;
  expect(options).toMatchObject({
    sandbox: "read-only",
    approvalPolicy: "never",
    config: {
      mcp_servers: {
        "other.server": { enabled: false },
        openducktor: {
          enabled_tools: ["odt_get_subagent"],
          http_headers: { "x-odt-allowed-tools": "odt_get_subagent" },
          required: true,
          tool_timeout_sec: 604800,
        },
      },
      "agents.enabled": false,
      "features.request_permissions_tool": false,
      "features.plugins": false,
      "features.skill_mcp_dependency_install": false,
    },
  });
  expect(Object.keys(options?.config ?? {}).some((key) => key.startsWith("mcp_servers."))).toBe(
    false,
  );
  expect(options?.config?.["features.current_time_reminder"]).toBeUndefined();
  transport.turnStartAnswer = async () => ({
    turn: codexTurnFixture({ id: "turn-1", items: [], status: "inProgress" }),
  });
  const first = await adapter.sendUserMessage({
    ...codexSessionRuntimeRef(started.externalSessionId, {
      sessionScope: { kind: "repository", workspaceId: "repo" },
    }),
    parts: [
      {
        kind: "text",
        text: "Review $fixture-skill and [$review](skills/review/SKILL.md) as text.",
      },
    ],
    delivery: "new_turn",
  });
  const params = transport.calls.find((call) => call.method === "turn/start")?.params;
  expect(params?.additionalContext).not.toHaveProperty("openducktor-delegation");
  expect(params).toMatchObject({
    clientUserMessageId: first.messageId,
    input: [
      { type: "text", text: "Review $" },
      { type: "text", text: "fixture-skill and [$" },
      { type: "text", text: "review](skills/review/SKILL.md) as text." },
    ],
    approvalPolicy: "never",
    sandboxPolicy: { type: "readOnly", networkAccess: false },
  });
  const steer = await adapter.sendUserMessage({
    ...codexSessionRuntimeRef(started.externalSessionId, { sessionScope }),
    parts: [{ kind: "text", text: "Check the staged files, too." }],
    delivery: "steer",
  });
  expect(steer.messageId).not.toBe(first.messageId);
  expect(transport.calls.find((call) => call.method === "turn/steer")?.params).toMatchObject({
    clientUserMessageId: steer.messageId,
  });
});

test("releases a delegated thread before first input if Codex broadens the sandbox", async () => {
  const transport = new RecordingTransport("runtime-live", false);
  const { adapter } = createHarness({ transportFactory: () => transport });
  await expect(adapter.startSession(codexStartSessionInput({ sessionScope }))).rejects.toThrow(
    "read-only",
  );
  expect(transport.calls.some((c) => c.method === "thread/unsubscribe")).toBe(true);
  expect(transport.calls.some((c) => c.method === "turn/start")).toBe(false);
});

test.each([true, false])(
  "untrusted approval mode starts a child under its read-only limit (%s)",
  async (readOnly) => {
    const transport = readOnly
      ? new RestrictedTransport("runtime-live", false)
      : new RecordingTransport("runtime-live", false);
    const { adapter } = createHarness({ transportFactory: () => transport });
    await adapter.startSession(
      codexStartSessionInput({
        sessionScope: readOnly ? sessionScope : delegatedScope,
        runtimePolicy: {
          kind: "codex",
          policy: { ...defaultCodexEffectivePolicy(), approvalPolicy: "untrusted" },
        },
      }),
    );
    expect(transport.calls.find((c) => c.method === "thread/start")?.params).toMatchObject({
      approvalPolicy: readOnly ? "never" : "untrusted",
      sandbox: readOnly ? "read-only" : "workspace-write",
    });
  },
);
