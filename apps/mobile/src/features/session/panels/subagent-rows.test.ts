import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  listSessionSubagents,
  subagentCardDetail,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import {
  buildSubagentRows,
  describeSubagent,
  subagentCardLabel,
  subagentsMenuDetail,
  subagentsSummaryLabel,
} from "./subagent-rows";

const parent = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "parent",
  runtimeKind: "opencode",
  workingDirectory: "/repo",
} as const;
const childKey = agentSessionIdentityKey({ ...parent, externalSessionId: "child-1" });

const subagent = (id: string, meta: Partial<SubagentMeta>) =>
  ({
    id,
    role: "system",
    content: "",
    timestamp: "2026-10-19T10:00:00.000Z",
    meta: { kind: "subagent", partId: id, correlationKey: id, status: "running", ...meta },
  }) satisfies AgentChatMessage;

const messages = (): AgentChatMessage[] => [
  subagent("explore", {
    agent: "explore",
    externalSessionId: "child-1",
    description: "Map the code",
  }),
  subagent("review", { status: "completed", startedAtMs: 0, endedAtMs: 2_500 }),
];

describe("subagentCardLabel", () => {
  const label = ({ meta }: { meta: SubagentMeta }, pending = 0): string => {
    const row = describeSubagent(meta, null, pending);
    const detail = subagentCardDetail(meta, pending);
    return subagentCardLabel(row, detail, "OpenCode runtime", "2s", "10:00");
  };

  test("reads the task, hidden facts, completion state and actual reply", () => {
    const message = subagent("review", {
      status: "completed",
      agent: "reviewer",
      description: "Check the patch",
      executionMode: "background",
      responsePreview: "Found two issues",
    });
    expect(label(message)).toBe(
      "Check the patch, reviewer, OpenCode runtime, background, Completed, Found two issues, 2s, 10:00",
    );
  });

  test("reads the state once when the detail is a status", () => {
    const message = subagent("explore", { agent: "explore", externalSessionId: "child-1" });
    expect(label(message)).toBe("explore, OpenCode runtime, Running, 2s, 10:00");
    expect(label(message, 1)).toBe("explore, OpenCode runtime, Waiting for input, 2s, 10:00");
  });

  test("reads the failure with or without a reason", () => {
    expect(label(subagent("review", { status: "error", error: "No access" }))).toBe(
      "Subagent, OpenCode runtime, Failed, No access, 2s, 10:00",
    );
    expect(label(subagent("review", { status: "error" }))).toBe(
      "Subagent, OpenCode runtime, Failed, 2s, 10:00",
    );
  });
});

describe("buildSubagentRows", () => {
  const review = (
    runId: string,
    outcome: { status: "succeeded"; preview: string } | { status: "cancelled" },
  ) =>
    subagent(runId, {
      agent: "Check the policy",
      description: "Check the policy",
      status: outcome.status === "succeeded" ? "completed" : "cancelled",
      externalSessionId: "child-1",
      managed: {
        subagentId: "one",
        run: {
          subagentId: "one",
          runId,
          title: "Check the policy",
          startedAt: "2026-10-19T10:00:00.000Z",
          model: {
            runtimeKind: "claude",
            runtimeProfileId: "team",
            providerId: "claude",
            modelId: "opus",
          },
          waitingFor: [],
          pendingInput: [],
          delivery: "delivered",
          ...outcome,
        },
      },
    });

  test("does not repeat a cancelled run's status as its summary", () => {
    const message = review("run1", { status: "cancelled" });
    const [row] = buildSubagentRows(listSessionSubagents([message]), parent, {});
    expect(row).toMatchObject({ statusLabel: "Cancelled", summary: null });
  });

  test("shows the latest reply under the assigned title in one row for all runs", () => {
    const rows = buildSubagentRows(
      listSessionSubagents([
        review("run1", { status: "succeeded", preview: "First" }),
        review("run2", { status: "succeeded", preview: "Last" }),
      ]),
      parent,
      {},
    );
    expect(rows).toMatchObject([
      {
        name: "Check the policy",
        summary: "Last",
        session: { subagentId: "one" },
        runtime: { runtimeKind: "claude" },
      },
    ]);
  });
  test("opens a Subagent with a session and shows the pending input of that session", () => {
    const rows = buildSubagentRows(listSessionSubagents(messages()), parent, { [childKey]: 1 });
    expect(rows[0]).toMatchObject({
      key: "explore",
      name: "explore",
      statusLabel: "Waiting for input",
      tone: "warning",
      pendingInputCount: 1,
      active: true,
      summary: "Map the code",
      session: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "child-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo",
      },
    });
    expect(rows[1]).toMatchObject({
      name: "Subagent",
      statusLabel: "Completed",
      tone: "success",
      durationMs: 2_500,
      active: false,
      session: null,
    });
  });

  test("a subagent from an earlier runtime keeps its profile, pending count and request scope", () => {
    const source = {
      ...parent,
      runtimeKind: "codex" as const,
      runtimeProfileId: "codex-work",
      sessionScope: { kind: "repository" as const, workspaceId: "ws-1" },
    };
    const message = subagent("prior", { externalSessionId: "child-1", sourceSession: source });
    const sourceKey = agentSessionIdentityKey({ ...source, externalSessionId: "child-1" });
    const rows = buildSubagentRows(listSessionSubagents([message]), parent, {
      [childKey]: 1,
      [sourceKey]: 3,
    });
    expect(rows[0]).toMatchObject({
      pendingInputCount: 3,
      runtime: source,
      session: { ...source, externalSessionId: "child-1" },
    });
  });

  test("a failed background subagent shows the failure even with an outstanding request", () => {
    const message = subagent("review", {
      externalSessionId: "child-1",
      status: "error",
      executionMode: "background",
      startedAtMs: 1_000,
      endedAtMs: 3_300,
      error: "Could not read the file.",
    });
    const rows = buildSubagentRows(listSessionSubagents([message]), parent, { [childKey]: 1 });
    expect(rows[0]).toMatchObject({
      statusLabel: "Failed",
      mode: "background",
      tone: "destructive",
      error: "Could not read the file.",
      durationMs: 2_300,
      active: false,
    });
  });

  test("says how many Subagents wait for input", () => {
    const rows = buildSubagentRows(listSessionSubagents(messages()), parent, { [childKey]: 2 });
    expect(subagentsSummaryLabel(rows)).toBe("Subagents, 2, 1 active, 1 waiting for input");
    const idle = buildSubagentRows(listSessionSubagents(messages()).slice(1), parent, {});
    expect(subagentsSummaryLabel(idle)).toBe("Subagents, 1");
    expect(subagentsMenuDetail(rows)).toBe("2 · 1 waiting for input · 1 active");
    expect(subagentsMenuDetail(idle)).toBe("1");
  });
});
