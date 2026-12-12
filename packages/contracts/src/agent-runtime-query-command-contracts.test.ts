import { expect, test } from "bun:test";
import {
  AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS,
  policyBoundSessionRefSchema,
} from "./agent-runtime-query-command-contracts";

import { HOST_COMMAND_NAMES } from "./host-command-contracts";
import { isHostReadCommand } from "./host-read-command-contracts";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";
const ref = {
  runnerId: RUNNER_ID,
  workspaceId: "repo",
  workingDirectory: "/repo/task",
  externalSessionId: "native",
};
for (const runtimeKind of ["opencode", "claude", "codex"] as const) {
  test(`${runtimeKind} preserves display inputs and rejects mismatched policies`, () => {
    const input = {
      ...ref,
      runtimeKind,
      runtimePolicy:
        runtimeKind === "codex"
          ? {
              kind: runtimeKind,
              policy: {
                sandboxMode: "workspace-write",
                approvalPolicy: "on-request",
                approvalsReviewer: "user",
                commandNetworkAccess: false,
                approvalsReviewerApplies: true,
              },
            }
          : { kind: runtimeKind },
      sessionScope: { kind: "repository", workspaceId: "workspace-1" },
      systemPrompt: "Context",
      model: { providerId: "native", modelId: "model" },
    };
    expect(policyBoundSessionRefSchema.parse(input)).toEqual(input);
    expect(
      policyBoundSessionRefSchema.safeParse({
        ...input,
        runtimePolicy: { kind: runtimeKind === "claude" ? "opencode" : "claude" },
      }).success,
    ).toBe(false);
    expect(
      policyBoundSessionRefSchema.safeParse({ ...input, endpoint: "http://127.0.0.1:7777" })
        .success,
    ).toBe(false);
  });
}

test("requires a positive history limit and preserves prompt context and diff anchors", () => {
  const input = { ...ref, runtimeKind: "opencode", runtimePolicy: { kind: "opencode" } };
  for (const limit of [0, -1, 0.5])
    expect(
      AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistory.inputSchema.safeParse({
        ...input,
        limit,
      }).success,
    ).toBe(false);
  const history = {
    ...input,
    limit: 20,
    systemPromptContext: { systemPrompt: "Saved", startedAt: "2026-09-10T00:00:00Z" },
  };
  expect(
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistory.inputSchema.parse(history),
  ).toEqual(history);
  expect(
    AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionDiff.inputSchema.parse({
      ...ref,
      runtimeKind: "opencode",
      runtimeHistoryAnchor: "turn",
    }).runtimeHistoryAnchor,
  ).toBe("turn");
});

test("reads compact history and one full tool part as host reads", () => {
  const input = { ...ref, runtimeKind: "opencode", runtimePolicy: { kind: "opencode" } };
  const { loadSessionHistory, loadSessionToolPart } = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS;
  expect(loadSessionHistory.inputSchema.parse({ ...input, toolDetails: "on_demand" })).toEqual({
    ...input,
    toolDetails: "on_demand",
  });
  expect(loadSessionHistory.inputSchema.safeParse({ ...input, toolDetails: "full" }).success).toBe(
    false,
  );
  const partInput = { ...input, partId: "part", callId: "call" };
  expect(loadSessionToolPart.inputSchema.parse(partInput)).toEqual(partInput);
  expect(loadSessionToolPart.inputSchema.safeParse({ ...partInput, partId: " " }).success).toBe(
    false,
  );
  expect(isHostReadCommand(loadSessionToolPart.command)).toBe(true);
  const part = {
    kind: "tool",
    messageId: "message",
    partId: "part",
    callId: "call",
    tool: "bash",
    toolType: "bash",
    status: "completed",
    output: "first characters",
    detailsOmitted: { output: true },
  };
  expect(loadSessionToolPart.responseSchema.parse(part)).toEqual(part);
  expect(
    loadSessionToolPart.responseSchema.safeParse({ ...part, detailsOmitted: { output: false } })
      .success,
  ).toBe(false);
});

test("retires native frontend query bridges", () => {
  expect(
    HOST_COMMAND_NAMES.some(
      (name) => name.startsWith("claude_") || name === "codex_app_server_request",
    ),
  ).toBe(false);
});

test("keeps the combined catalog read on the complete-catalog input contract", () => {
  const input = {
    runnerId: RUNNER_ID,
    workspaceId: "repo",
    runtimeKind: "opencode",
    workingDirectory: "/repo/worktree",
  };
  const schema = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadCatalog.inputSchema;
  expect(schema.parse(input)).toEqual(input);
  expect(schema.safeParse({ ...input, surfaces: ["models"] }).success).toBe(false);
});
