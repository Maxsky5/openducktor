import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { subagentCardDetail } from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import {
  buildSubagentTree,
  type SubagentTreeRow,
} from "@openducktor/frontend-core/sessions/session-view/subagent-tree";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import {
  describeSubagent,
  subagentCardLabel,
  subagentIndentLevel,
  subagentRootStatus,
  subagentRowLabel,
  subagentsMenuItemDetail,
  subagentsSummaryLabel,
  subagentTreeRow,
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

/**
 * The tree of the root messages. `live` holds the Subagent messages of a child session by its
 * external ID, and `pending` the pending input of a session by its identity key.
 */
const buildTree = (
  rootMessages: readonly AgentChatMessage[],
  {
    pending = {},
    live = {},
  }: {
    pending?: Readonly<Record<string, number>>;
    live?: Readonly<Record<string, readonly AgentChatMessage[]>>;
  } = {},
) =>
  buildSubagentTree({
    root: parent,
    rootChat: null,
    rootSegments: [],
    readsEnabled: false,
    read: () => ({ messages: undefined, error: null }),
    live: (session) =>
      session.externalSessionId === parent.externalSessionId
        ? rootMessages
        : (live[session.externalSessionId] ?? null),
    pendingCount: (target) => pending[agentSessionIdentityKey(target)] ?? 0,
    managed: () => null,
    projectManaged: (messages) => messages,
    handoffSessions: () => [],
    retry: () => () => {},
  });

const subagentItems = (rows: readonly SubagentTreeRow[]) =>
  rows.flatMap((row) => (row.kind === "subagent" ? [row] : []));

const treeRows = (...args: Parameters<typeof buildTree>) =>
  subagentItems(buildTree(...args).rows).map(subagentTreeRow);

describe("subagentTreeRow", () => {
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
    const [row] = treeRows([review("run1", { status: "cancelled" })]);
    expect(row).toMatchObject({ statusLabel: "Cancelled", summary: null, active: false });
  });

  test("shows the latest reply under the assigned title in one row for all runs", () => {
    const rows = treeRows([
      review("run1", { status: "succeeded", preview: "First" }),
      review("run2", { status: "succeeded", preview: "Last" }),
    ]);
    expect(rows).toMatchObject([
      {
        title: "Check the policy",
        summary: "Last",
        session: { subagentId: "one" },
        runtime: { runtimeKind: "claude", runtimeProfileId: "team" },
      },
    ]);
  });

  test("titles a row by its task and opens a Subagent with the pending input of its session", () => {
    const rows = treeRows(messages(), { pending: { [childKey]: 1 } });
    expect(rows[0]).toMatchObject({
      key: expect.stringContaining("explore"),
      title: "Map the code",
      name: "explore",
      statusLabel: "Waiting for input",
      tone: "warning",
      pendingInputCount: 1,
      active: true,
      summary: null,
      depth: 0,
      session: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "child-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo",
      },
    });
    expect(rows[1]).toMatchObject({
      title: "Subagent",
      statusLabel: "Completed",
      tone: "success",
      durationMs: 2_500,
      active: false,
      session: null,
    });
  });

  test("shows the prompt under the agent name when the Subagent has no task", () => {
    const [row] = treeRows([subagent("ask", { agent: "explore", prompt: "Find the bug" })]);
    expect(row).toMatchObject({ title: "explore", summary: "Find the bug" });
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
    const [row] = treeRows([message], { pending: { [childKey]: 1, [sourceKey]: 3 } });
    expect(row).toMatchObject({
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
    const [row] = treeRows([message], { pending: { [childKey]: 1 } });
    expect(row).toMatchObject({
      statusLabel: "Failed",
      mode: "background",
      tone: "destructive",
      error: "Could not read the file.",
      durationMs: 2_300,
      active: false,
    });
  });

  test("lists the Subagents of a Subagent under it, one level deeper", () => {
    const rows = treeRows(messages(), {
      live: {
        "child-1": [
          subagent("nested", {
            agent: "explore",
            description: "Read the tests",
            externalSessionId: "child-2",
          }),
        ],
      },
    });
    expect(rows.map(({ title, depth }) => [title, depth])).toEqual([
      ["Map the code", 0],
      ["Read the tests", 1],
      ["Subagent", 0],
    ]);
  });
});

describe("subagentIndentLevel", () => {
  test("indents up to three levels", () => {
    expect([0, 1, 2, 3, 4, 9].map(subagentIndentLevel)).toEqual([0, 1, 2, 3, 3, 3]);
  });
});

describe("subagentRowLabel", () => {
  test("reads the name, level, status, task, runtime, pending input and duration", () => {
    const [row] = treeRows(
      [
        subagent("explore", {
          agent: "explore",
          externalSessionId: "child-1",
          prompt: "Map the code",
        }),
      ],
      { pending: { [childKey]: 2 } },
    );
    expect(subagentRowLabel(row!, "OpenCode runtime", "4s")).toBe(
      "explore, level 1, Waiting for input, Map the code, OpenCode runtime, 2 pending, 4s",
    );
  });
});

describe("Subagent counts", () => {
  test("say how many Subagents of the tree run and wait for input", () => {
    const tree = buildTree(messages(), {
      pending: { [childKey]: 2 },
      live: { "child-1": [subagent("nested", { externalSessionId: "child-2" })] },
    });
    expect(subagentsSummaryLabel(tree.counts)).toBe("Subagents, 3, 2 active, 1 waiting for input");
    expect(subagentsMenuItemDetail({ directCount: 2, tree })).toBe(
      "3 · 1 waiting for input · 2 active",
    );
    const idle = buildTree(messages().slice(1));
    expect(subagentsSummaryLabel(idle.counts)).toBe("Subagents, 1");
    expect(subagentsMenuItemDetail({ directCount: 1, tree: idle })).toBe("1");
  });

  test("count the direct Subagents until the tree loads, and hide the item without any", () => {
    const empty = buildTree([]);
    expect(subagentsMenuItemDetail({ directCount: 2, tree: empty })).toBe("2");
    expect(subagentsMenuItemDetail({ directCount: 0, tree: empty })).toBeNull();
  });
});

describe("subagentRootStatus", () => {
  test("follows the history load of the session, with its reason and retry", () => {
    const retry = () => {};
    expect(subagentRootStatus("loading", undefined, retry)).toEqual({ kind: "loading" });
    expect(subagentRootStatus("loaded", undefined, retry)).toEqual({ kind: "ready" });
    expect(subagentRootStatus(undefined, undefined, retry)).toEqual({ kind: "ready" });
    expect(subagentRootStatus("failed", "Host offline", retry)).toEqual({
      kind: "failed",
      reason: "Host offline",
      retry,
    });
    expect(subagentRootStatus("failed", undefined, retry)).toMatchObject({
      reason: "Could not load the session history.",
    });
  });
});
