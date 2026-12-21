import { expect, mock, test } from "bun:test";
import type { AgentSessionHistoryMessage } from "@openducktor/core";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  AgentOperationsContext,
  AgentSessionsContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import { buildMessage } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createSettingsSnapshotFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { fireEvent, render, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import type { SubagentTreeRoot } from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import { formatSubagentCounts, SubagentTreeView } from "./session-subagents-tab";

const parent = {
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex" as const,
  workingDirectory: "/repo",
  externalSessionId: "root",
  sessionScope: { kind: "repository" as const, workspaceId: "workspace" },
};

const subagentMeta = (id: string, status: "running" | "completed", startedAtMs: number) =>
  ({
    kind: "subagent",
    partId: id,
    correlationKey: id,
    status,
    description: `Task ${id}`,
    externalSessionId: id,
    startedAtMs,
    ...(status === "completed" && { endedAtMs: startedAtMs + 2_000 }),
  }) as const;

const historyOf = (...ids: string[]): AgentSessionHistoryMessage[] =>
  ids.map((id) => ({
    messageId: `message:${id}`,
    role: "assistant",
    timestamp: "2026-12-21T08:00:00.000Z",
    text: "",
    parts: [
      {
        kind: "subagent",
        messageId: `message:${id}`,
        partId: id,
        correlationKey: id,
        status: "completed",
        description: `Task ${id}`,
        externalSessionId: id,
        startedAtMs: 1_000,
        endedAtMs: 2_000,
      },
    ],
  }));

const renderTab = (reads: Record<string, AgentSessionHistoryMessage[] | Error>) => {
  const connection = createTestClientConnection({
    client: {
      subagentsList: async () => [],
      workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
    },
  });
  const readSessionSubagentHistory = mock(
    async ({ externalSessionId }: { externalSessionId: string }) => {
      const read = reads[externalSessionId] ?? [];
      if (read instanceof Error) throw read;
      return read;
    },
  );
  const open = mock(() => {});
  const root: SubagentTreeRoot = {
    workspaceId: "workspace",
    parent,
    messages: [buildMessage("system", "", { meta: subagentMeta("a", "running", 5_000) })],
    status: { kind: "ready" },
  };
  const Tree = (): ReactElement => (
    <AgentOperationsContext value={createAgentOperationsFixture({ readSessionSubagentHistory })}>
      <AgentSessionsContext value={createAgentSessionsStore("workspace")}>
        <SubagentTreeView root={root} onOpen={open} />
      </AgentSessionsContext>
    </AgentOperationsContext>
  );
  const view = render(
    <QueryProvider connection={connection}>
      <Tree />
    </QueryProvider>,
  );
  return { view, open, readSessionSubagentHistory };
};

test("shows the subagents of subagents and opens a row", async () => {
  const { view, open } = renderTab({ root: historyOf("b"), a: historyOf("a1") });
  await waitFor(() => expect(view.getByText("Task a1")).toBeTruthy());
  const items = view.getAllByRole("treeitem");
  expect(
    items.map((item) => [item.textContent?.split(/\d/)[0], item.getAttribute("aria-level")]),
  ).toEqual([
    ["Task a", "1"],
    ["Task a", "2"],
    ["Task b", "1"],
  ]);
  expect(view.getByText("1 running · 2 done · 3 subagents")).toBeTruthy();
  fireEvent.click(view.getByText("Task a1"));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ title: "Task a1" }));
});

test("keeps the other rows when the subagents of one subagent cannot load", async () => {
  const { view } = renderTab({ root: [], a: new Error("Codex is offline.") });
  await waitFor(() => expect(view.getByRole("alert").textContent).toContain("Codex is offline."));
  expect(view.getByRole("treeitem", { name: /Task a/ })).toBeTruthy();
  expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
});

test("moves the focus between rows with the arrow keys", async () => {
  const { view } = renderTab({ root: historyOf("b") });
  await waitFor(() => expect(view.getAllByRole("treeitem")).toHaveLength(2));
  const [first, second] = view.getAllByRole("treeitem");
  expect(first?.tabIndex).toBe(0);
  expect(second?.tabIndex).toBe(-1);
  fireEvent.keyDown(first!, { key: "ArrowDown" });
  await waitFor(() => expect(document.activeElement).toBe(second!));
});

test("formats the counts of the tree", () => {
  expect(
    formatSubagentCounts({
      running: 2,
      waiting_for_input: 1,
      done: 48,
      failed: 0,
      cancelled: 0,
      unknown: 0,
      total: 51,
    }),
  ).toBe("2 running · 1 waiting for input · 48 done · 51 subagents");
});
