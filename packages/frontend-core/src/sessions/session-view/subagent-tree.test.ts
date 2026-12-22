import { describe, expect, test } from "bun:test";
import type { SubagentLink, SubagentRun } from "@openducktor/contracts";
import { testRunnerWorkspace, TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { workspaceSessionRecord } from "../../test-support/workspace-session-fixtures";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import { createSessionMessagesState } from "../agent-orchestrator/support/messages";
import { managedRunMessage, projectManagedSubagents } from "../transcript/managed-subagents";
import type { SubagentMeta } from "../messages/agent-chat-message-card-model.types";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import {
  buildSubagentTree,
  createSubagentTreeMemo,
  type SubagentTreeSources,
  subagentTreeReadOrder,
} from "./subagent-tree";
import {
  isSubagentActive,
  sortDirectSubagentRows,
  subagentIndentLevel,
  subagentTitle,
} from "./subagent-list";

const session = (externalSessionId: string): AgentSessionTranscriptTarget => ({
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  workingDirectory: "/repo",
  externalSessionId,
});

const subagent = (id: string, fields: Partial<SubagentMeta> = {}): AgentChatMessage => ({
  id: `message:${id}`,
  role: "assistant",
  content: "",
  timestamp: "2026-12-21T08:00:00.000Z",
  meta: {
    kind: "subagent",
    partId: id,
    correlationKey: id,
    status: "completed",
    description: id,
    externalSessionId: id,
    ...fields,
  },
});

const ROOT = session("root");

const sources = (
  reads: Record<string, readonly AgentChatMessage[] | Error>,
  overrides: Partial<SubagentTreeSources> = {},
): SubagentTreeSources => ({
  root: ROOT,
  rootChat: null,
  rootSegments: [],
  readsEnabled: true,
  read: ({ externalSessionId }) => {
    const read = reads[externalSessionId];
    return read instanceof Error
      ? { messages: undefined, error: read }
      : { messages: read, error: null };
  },
  live: () => null,
  pendingCount: () => 0,
  managed: () => null,
  projectManaged: (messages) => messages,
  handoffSessions: () => [],
  retry: () => () => {},
  ...overrides,
});

const rowPath = (tree: ReturnType<typeof buildSubagentTree>) =>
  tree.rows.map((row) =>
    row.kind === "subagent" ? `${row.depth}:${row.meta.partId}` : `${row.depth}:failed`,
  );

describe("buildSubagentTree", () => {
  test("nests the subagents of each subagent and reads each level breadth first", () => {
    const tree = buildSubagentTree(
      sources({
        root: [subagent("a", { startedAtMs: 1 }), subagent("b", { startedAtMs: 2 })],
        a: [subagent("a1")],
        b: [],
        a1: [subagent("a1x")],
      }),
    );
    expect(rowPath(tree)).toEqual(["0:b", "0:a", "1:a1", "2:a1x"]);
    expect(tree.counts.total).toBe(4);
    expect(subagentTreeReadOrder(tree).map((read) => read.externalSessionId)).toEqual([
      "root",
      "b",
      "a",
      "a1",
      "a1x",
    ]);
  });

  test("puts a branch with an active descendant first, then the newest start", () => {
    const tree = buildSubagentTree(
      sources({
        root: [
          subagent("old", { startedAtMs: 1 }),
          subagent("new", { startedAtMs: 3 }),
          subagent("busy", { startedAtMs: 2 }),
        ],
        old: [subagent("running", { status: "running" })],
      }),
    );
    expect(rowPath(tree)).toEqual(["0:old", "1:running", "0:new", "0:busy"]);
    expect(tree.counts.running).toBe(1);
    expect(tree.counts.done).toBe(3);
  });

  test("keeps the other rows when the read of one subagent fails", () => {
    const tree = buildSubagentTree(
      sources({ root: [subagent("a"), subagent("b")], a: new Error("Codex is offline.") }),
    );
    expect(rowPath(tree)).toEqual(["0:a", "1:failed", "0:b"]);
    const failure = tree.rows[1];
    expect(failure?.kind === "children_failed" && failure.reason).toBe("Codex is offline.");
  });

  test("merges the live state over the read of the same subagent", () => {
    const tree = buildSubagentTree(
      sources(
        {
          root: [subagent("a", { status: "running" })],
          a: [subagent("x", { status: "running" })],
        },
        {
          live: ({ externalSessionId }) => {
            if (externalSessionId === "root") return [subagent("a", { status: "completed" })];
            return externalSessionId === "a" ? [subagent("x", { status: "completed" })] : null;
          },
        },
      ),
    );
    expect(tree.rows.map((row) => row.kind === "subagent" && row.state)).toEqual(["done", "done"]);
  });

  test("keeps the end of a run that the live state missed, until the subagent runs again", () => {
    const stateWhenLiveStartedAt = (startedAtMs: number) =>
      buildSubagentTree(
        sources(
          { root: [subagent("a", { startedAtMs: 1, endedAtMs: 5 })] },
          {
            live: (target) =>
              target === ROOT ? [subagent("a", { status: "running", startedAtMs })] : null,
          },
        ),
      ).rows.map((row) => row.kind === "subagent" && row.state);
    expect(stateWhenLiveStartedAt(1)).toEqual(["done"]);
    expect(stateWhenLiveStartedAt(6)).toEqual(["running"]);
  });

  test("shows a resumed subagent once when its live key differs from its history key", () => {
    const resumed = subagent("send-tool", { externalSessionId: "a", status: "running" });
    const tree = buildSubagentTree(
      sources(
        { root: [subagent("agent-tool", { externalSessionId: "a" })] },
        { live: (target) => (target === ROOT ? [resumed] : null) },
      ),
    );
    expect(rowPath(tree)).toEqual(["0:send-tool"]);
    expect(tree.counts).toMatchObject({ running: 1, total: 1 });
  });

  test("shows only the live rows when the host cannot read subagents", () => {
    const tree = buildSubagentTree(
      sources(
        { root: [subagent("old")] },
        { readsEnabled: false, live: (target) => (target === ROOT ? [subagent("a")] : null) },
      ),
    );
    expect(rowPath(tree)).toEqual(["0:a"]);
    expect(tree.reads).toEqual([]);
  });

  test("reads the earlier handoff sessions of the root", () => {
    const earlier = {
      ...session("earlier"),
      runtimeKind: "claude" as const,
      sessionScope: null,
    };
    const tree = buildSubagentTree(
      sources(
        {
          root: [subagent("new", { startedAtMs: 5 })],
          earlier: [subagent("old", { startedAtMs: 0, sourceSession: earlier })],
        },
        {
          rootSegments: [earlier],
        },
      ),
    );
    expect(rowPath(tree)).toEqual(["0:new", "0:old"]);
    const old = tree.rows[1];
    expect(old?.kind === "subagent" && old.target?.runtimeKind).toBe("claude");
  });

  test("keeps the levels and rows whose data did not change", () => {
    const memo = createSubagentTreeMemo();
    const reads = { root: [subagent("a"), subagent("b")], a: [subagent("a1")], b: [] };
    let liveA: readonly AgentChatMessage[] | null = null;
    const build = () =>
      buildSubagentTree(
        sources(reads, { live: (target) => (target.externalSessionId === "a" ? liveA : null) }),
        memo,
      );
    const first = build();
    expect(build()).toBe(first);

    liveA = [subagent("a1", { status: "running" })];
    const changed = build();
    expect(changed).not.toBe(first);
    expect(changed.rows.find((row) => row.key.endsWith(":b"))).toBe(
      first.rows.find((row) => row.key.endsWith(":b")),
    );
    expect(changed.counts.running).toBe(1);
  });

  test("keeps the rows of an earlier handoff session while the live state changes", () => {
    const memo = createSubagentTreeMemo();
    const earlier = session("earlier");
    const reads = { root: [], earlier: [subagent("old")] };
    const build = (live: readonly AgentChatMessage[]) =>
      buildSubagentTree(
        sources(reads, { rootSegments: [earlier], live: (item) => (item === ROOT ? live : null) }),
        memo,
      );
    const first = build([subagent("new", { status: "running" })]);
    const second = build([subagent("new", { status: "completed" })]);
    const old = (tree: typeof first) => tree.rows.find((row) => row.key.endsWith(":old"));
    expect(old(second)).toBeDefined();
    expect(old(second)).toBe(old(first));
  });

  test("keeps the levels below a subagent whose status changes", () => {
    const memo = createSubagentTreeMemo();
    const children = [subagent("a1"), subagent("a2")];
    const build = (status: SubagentMeta["status"]) =>
      buildSubagentTree(sources({ root: [subagent("a", { status })], a: children }), memo);
    const first = build("running");
    const second = build("completed");
    expect(second.rows[0]).not.toBe(first.rows[0]);
    expect(second.rows.slice(1).every((row, index) => row === first.rows[index + 1])).toBe(true);
  });

  test("keeps the tree when a first read finds no subagents", () => {
    const memo = createSubagentTreeMemo();
    const root = [subagent("a")];
    const first = buildSubagentTree(sources({ root }), memo);
    expect(buildSubagentTree(sources({ root, a: [] }), memo)).toBe(first);
  });
});

describe("OpenDucktor subagents of the root", () => {
  const scope = testRunnerWorkspace();
  const chat = {
    kind: "workspace_session",
    workspaceId: scope.workspaceId,
    sessionId: "root",
  } as const;
  const child = { ...chat, sessionId: "child" };
  const link: SubagentLink = {
    kind: "workspace_session",
    subagentId: "review",
    title: "Review",
    parent: chat,
    child,
    record: workspaceSessionRecord(child.sessionId, {
      runtimeKind: "claude",
      manualTitle: "Review",
    }),
  };
  const run: SubagentRun = {
    title: "Review",
    subagentId: "review",
    runId: "first",
    status: "succeeded",
    startedAt: "2026-12-01T10:00:00.000Z",
    endedAt: "2026-12-01T10:00:45.000Z",
    model: {
      runtimeKind: "claude",
      runtimeProfileId: "claude",
      providerId: "team",
      modelId: "opus",
    },
    pendingInput: [],
    waitingFor: [],
  };

  test("keep the run of the history with its time and session when the store has only the link", () => {
    const tree = buildSubagentTree(
      sources(
        { root: [managedRunMessage(run)] },
        {
          rootChat: chat,
          managed: () => ({ runs: [], links: [link] }),
          projectManaged: (messages, managed, parent) =>
            projectManagedSubagents(
              createSessionMessagesState(parent.externalSessionId, messages),
              managed.runs,
              managed.links,
              scope,
            ).items,
        },
      ),
    );
    const row = tree.rows[0];
    expect(row?.kind === "subagent" && row.state).toBe("done");
    expect(row?.kind === "subagent" && row.meta.endedAtMs! - row.meta.startedAtMs!).toBe(45_000);
    expect(row?.kind === "subagent" && row.target?.externalSessionId).toBeTruthy();
  });
});

describe("subagent lists", () => {
  test("tick only while a subagent runs or waits", () => {
    const meta = (fields: Partial<SubagentMeta>): SubagentMeta => ({
      kind: "subagent",
      partId: "a",
      correlationKey: "a",
      status: "completed",
      ...fields,
    });
    expect(isSubagentActive(meta({ status: "pending", startedAtMs: 1 }))).toBe(true);
    expect(isSubagentActive(meta({ status: "completed" }))).toBe(false);
    const run: SubagentRun = {
      subagentId: "a",
      runId: "1",
      title: "a",
      status: "unconfirmed",
      startedAt: "2026-12-01T10:00:00.000Z",
      model: { runtimeKind: "claude", runtimeProfileId: "claude", providerId: "p", modelId: "m" },
      pendingInput: [],
      waitingFor: [],
    };
    const unconfirmed = meta({ status: "pending", managed: { subagentId: "a", run } });
    expect(isSubagentActive(unconfirmed)).toBe(false);
  });

  test("indents up to level 3, and keeps that indent below it", () => {
    expect([0, 1, 2, 3, 4, 9].map(subagentIndentLevel)).toEqual([0, 1, 2, 3, 3, 3]);
  });

  test("shows a cancelled subagent as cancelled", () => {
    const tree = buildSubagentTree(sources({ root: [subagent("a", { status: "cancelled" })] }));
    expect(tree.counts).toMatchObject({ cancelled: 1, done: 0 });
  });

  test("names a subagent by its task, then its agent", () => {
    expect(subagentTitle({ description: " Review ", agent: "Ada (reviewer)" })).toBe("Review");
    expect(subagentTitle({ agent: "Ada (reviewer)" })).toBe("Ada (reviewer)");
    expect(subagentTitle({})).toBe("Subagent");
  });

  test("orders direct subagents: waiting, then running, then others, newest start first", () => {
    const rows = sortDirectSubagentRows([
      { id: "done-old", state: "done" as const, startedAtMs: 1 },
      { id: "running", state: "running" as const, startedAtMs: 2 },
      { id: "no-start", state: "done" as const },
      { id: "waiting", state: "waiting_for_input" as const, startedAtMs: 0 },
      { id: "done-new", state: "done" as const, startedAtMs: 5 },
    ]);
    expect(rows.map((row) => row.id)).toEqual([
      "waiting",
      "running",
      "done-new",
      "done-old",
      "no-start",
    ]);
  });
});
