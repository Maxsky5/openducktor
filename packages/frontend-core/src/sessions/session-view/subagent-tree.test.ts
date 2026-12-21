import { describe, expect, test } from "bun:test";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import type { SubagentMeta } from "../messages/agent-chat-message-card-model.types";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import { buildSubagentTree, type SubagentTreeSources } from "./subagent-tree";
import { sortDirectSubagentRows, subagentTitle } from "./subagent-list";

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

const sources = (
  reads: Record<string, readonly AgentChatMessage[] | Error>,
  overrides: Partial<SubagentTreeSources> = {},
): SubagentTreeSources => ({
  rootParent: session("root"),
  rootMessages: undefined,
  readsEnabled: true,
  read: ({ externalSessionId }) => {
    const read = reads[externalSessionId];
    return read instanceof Error
      ? { messages: undefined, error: read }
      : { messages: read, error: null };
  },
  live: () => null,
  pendingCount: () => 0,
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
    expect(tree.reads.map((read) => read.session.externalSessionId)).toEqual([
      "root",
      "a",
      "b",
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
          rootMessages: [subagent("a", { status: "completed" })],
          live: ({ externalSessionId }) =>
            externalSessionId === "a" ? [subagent("x", { status: "completed" })] : null,
        },
      ),
    );
    expect(tree.rows.map((row) => row.kind === "subagent" && row.state)).toEqual(["done", "done"]);
  });

  test("shows only the root transcript when the host cannot read subagents", () => {
    const tree = buildSubagentTree(
      sources({}, { readsEnabled: false, rootMessages: [subagent("a")] }),
    );
    expect(rowPath(tree)).toEqual(["0:a"]);
    expect(tree.reads).toEqual([]);
  });
});

describe("subagent lists", () => {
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
