import { expect, jest, mock, test } from "bun:test";
import type { AgentSessionHistoryMessage } from "@openducktor/core";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  AgentOperationsContext,
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import { buildMessage } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import {
  subagentHistoryOf as historyOf,
  subagentParent as parent,
} from "@openducktor/frontend-core/test-support/subagent-tree-fixture";
import {
  createHostRuntimeStatusContextValue,
  createSettingsSnapshotFixture,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createAgentSessionFixture } from "@/test-utils/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { Activity, type ReactElement } from "react";
import { upsertSessionMessage } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import { QueryProvider } from "@/test-utils/query-provider";
import type { SubagentTreeRoot } from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import { SubagentTreeView } from "./session-subagents-tab";
import { formatSubagentCounts, treeConnectors } from "./subagent-tree-layout";

// The time of a running subagent changes on each second of the clock.
setupTestingLibraryFakeTimers();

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
    chat: null,
    links: undefined,
  };
  const store = createAgentSessionsStore("workspace");
  const showLive = (...metas: ReturnType<typeof subagentMeta>[]) =>
    store.replaceSession(
      createAgentSessionFixture({
        ...parent,
        messages: metas.map((meta) => buildMessage("system", "", { id: meta.partId, meta })),
      }),
    );
  showLive(subagentMeta("a", "running", 5_000));
  const runtimeStatus = createHostRuntimeStatusContextValue();
  // Each render of a row reads the profiles of its runner once.
  const forRunner = mock(() => runtimeStatus);
  const Tree = ({ isShown }: { isShown: boolean }): ReactElement => (
    <AgentOperationsContext value={createAgentOperationsFixture({ readSessionSubagentHistory })}>
      <AgentSessionsContext value={store}>
        <HostRuntimeStatusContext value={{ ...runtimeStatus, forRunner }}>
          <Activity mode={isShown ? "visible" : "hidden"}>
            <SubagentTreeView root={root} onOpen={open} />
          </Activity>
        </HostRuntimeStatusContext>
      </AgentSessionsContext>
    </AgentOperationsContext>
  );
  const page = (isShown: boolean) => (
    <QueryProvider connection={connection}>
      <Tree isShown={isShown} />
    </QueryProvider>
  );
  const view = render(page(true));
  const setShown = (isShown: boolean) => view.rerender(page(isShown));
  const historyReads = () =>
    readSessionSubagentHistory.mock.calls.map(([{ externalSessionId }]) => externalSessionId);
  return { view, open, store, showLive, setShown, historyReads, rowRenders: forRunner.mock };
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

test("renders only the row of a subagent that changed", async () => {
  const { view, showLive, rowRenders } = renderTab({ root: historyOf("b", "c", "d") });
  await waitFor(() => expect(view.getAllByRole("treeitem")).toHaveLength(4));
  const before = rowRenders.calls.length;
  act(() => showLive(subagentMeta("a", "completed", 5_000)));
  expect(view.getByText("4 done · 4 subagents")).toBeTruthy();
  expect(rowRenders.calls.length - before).toBe(1);
});

test("an arrow key renders only the two rows that it moves the focus between", async () => {
  const { view, rowRenders } = renderTab({ root: historyOf("b", "c", "d") });
  await waitFor(() => expect(view.getAllByRole("treeitem")).toHaveLength(4));
  const [first, second] = view.getAllByRole("treeitem");
  act(() => first!.focus());
  const before = rowRenders.calls.length;
  fireEvent.keyDown(first!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(second!);
  expect(rowRenders.calls.length - before).toBe(2);
});

test("keeps the keyboard focus on its subagent when the order changes", async () => {
  const { view, showLive } = renderTab({ root: [] });
  const show = (status: "running" | "completed") =>
    act(() => showLive(subagentMeta("a", "running", 5_000), subagentMeta("e", status, 9_000)));
  await waitFor(() => expect(view.getAllByRole("treeitem")).toHaveLength(1));
  show("running");
  const row = view.getAllByRole("treeitem")[1]!;
  act(() => row.focus());
  show("completed");
  expect(view.getAllByRole("treeitem")[0]).toBe(row);
  expect(view.getAllByRole("treeitem").map((item) => item.tabIndex)).toEqual([0, -1]);
  expect(document.activeElement).toBe(row);
});

/** Shows 80 running subagents, `s0` first. `finish` ends one, so it moves below all others. */
const renderRunning = async () => {
  const { view, showLive } = renderTab({ root: [] });
  const show = (finished?: string) =>
    act(() =>
      showLive(
        ...Array.from({ length: 80 }, (_, index) => {
          const id = `s${index}`;
          return subagentMeta(id, id === finished ? "completed" : "running", 90_000 - index);
        }),
      ),
    );
  show();
  await waitFor(() => expect(view.getByRole("treeitem", { name: /Task s0/ })).toBeTruthy());
  const tabStops = () => view.getAllByRole("treeitem").filter((item) => item.tabIndex === 0);
  return { view, finish: show, tabStops };
};

test("moves the focus to a visible row when its subagent leaves the rendered rows", async () => {
  const { view, finish, tabStops } = await renderRunning();
  act(() => view.getByRole("treeitem", { name: /Task s0/ }).focus());
  finish("s0");
  expect(view.queryByRole("treeitem", { name: /Task s0/ })).toBeNull();
  expect(tabStops()).toEqual([view.getByRole("treeitem", { name: /Task s1 / })]);
  expect(document.activeElement).toBe(tabStops()[0]!);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(view.getByRole("treeitem", { name: /Task s2 / }));
});

test("moves the focus to the next row when a row that the arrow keys reached finishes", async () => {
  const { view, finish, tabStops } = await renderRunning();
  // The test DOM has no layout, so the list has no visible area of its own.
  Object.defineProperty(view.getByRole("tree"), "clientHeight", { value: 400 });
  act(() => view.getByRole("treeitem", { name: /Task s0/ }).focus());
  for (let step = 0; step < 5; step += 1) {
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  }
  expect(document.activeElement).toBe(view.getByRole("treeitem", { name: /Task s5 / }));
  finish("s5");
  expect(tabStops()).toEqual([view.getByRole("treeitem", { name: /Task s6 / })]);
  expect(document.activeElement).toBe(tabStops()[0]!);
});

test("moves the focus from Retry to a row with a tree key, and not without one", async () => {
  const { view, showLive } = renderTab({ root: historyOf("b"), a: new Error("Codex is offline.") });
  const retry = await view.findByRole("button", { name: "Retry" });
  act(() => retry.focus());
  act(() => showLive(subagentMeta("a", "completed", 5_000)));
  expect(document.activeElement).toBe(view.getByRole("button", { name: "Retry" }));
  fireEvent.keyDown(document.activeElement!, { key: "End" });
  expect(document.activeElement).toBe(view.getByRole("treeitem", { name: /Task b/ }));
});

test("keeps a Tab stop without taking the focus from another control", async () => {
  const { view, finish, tabStops } = await renderRunning();
  act(() => view.getByRole("treeitem", { name: /Task s0/ }).focus());
  const other = document.createElement("button");
  document.body.append(other);
  act(() => other.focus());
  finish("s0");
  expect(tabStops()).toHaveLength(1);
  expect(document.activeElement).toBe(other);
});

test("keeps the focus on the last row when a new subagent comes above it", async () => {
  const { view, showLive } = renderTab({ root: [] });
  await waitFor(() => expect(view.getAllByRole("treeitem")).toHaveLength(1));
  act(() => view.getByRole("treeitem").focus());
  act(() => showLive(subagentMeta("a", "running", 5_000), subagentMeta("e", "running", 9_000)));
  const row = view.getByRole("treeitem", { name: /Task a/ });
  expect(row.tabIndex).toBe(0);
  expect(document.activeElement).toBe(row);
});

test("a list that was hidden for long returns with its rows, and reads only what ran", async () => {
  const reads = { root: historyOf("b"), a: historyOf("a1"), b: historyOf("b1") };
  const { view, store, setShown, historyReads } = renderTab(reads);
  const titles = () =>
    view.getAllByRole("treeitem").map((item) => item.querySelector("[title^=Task]")?.textContent);
  await waitFor(() => expect(titles()).toEqual(["Task a", "Task a1", "Task b", "Task b1"]));
  const firstReads = historyReads().length;
  setShown(false);
  // The query cache drops a read without an observer after 10 minutes.
  await act(async () => void jest.advanceTimersByTime(11 * 60_000));
  const ran = { ...parent, externalSessionId: "b" };
  act(() => {
    store.replaceSession(createAgentSessionFixture({ ...ran, livePresence: "present" }));
    store.updateSession(ran, (session) => ({
      ...session,
      livePresence: "absent",
      messages: upsertSessionMessage(session, buildMessage("assistant", "Done", { id: "done" })),
    }));
  });
  reads.b = historyOf("b1", "b2");
  setShown(true);
  expect(titles()).toEqual(["Task a", "Task a1", "Task b", "Task b1"]);
  await waitFor(() => expect(titles()).toContain("Task b2"));
  expect(historyReads().slice(firstReads)).toEqual(["b", "b2"]);
});

test("formats the counts of the tree, and breaks the line only between counts", () => {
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
  ).toBe("2\u00a0running · 1\u00a0waiting\u00a0for\u00a0input · 48\u00a0done · 51\u00a0subagents");
});

test("connects rows deeper than level 3 in the column of level 3, beside the row", () => {
  const level3 = treeConnectors(3, { continues: true, ancestors: [1, 2] });
  const level4 = treeConnectors(4, { continues: false, ancestors: [1, 2, 3] });
  const level5 = treeConnectors(5, { continues: false, ancestors: [1, 2] });
  expect(level3.elbow).toEqual({ left: 55, width: 5 });
  expect(level4.elbow).toEqual(level3.elbow);
  expect(level5.elbow).toEqual(level3.elbow);
  // The row starts at its padding and indent, after the line, so the line never crosses it.
  expect(level4.lines.every((line) => line.left < 8 + 48)).toBe(true);
  // The level 3 ancestor continues, so the shared column draws at full height.
  expect(level4.lines.find((line) => line.left === 55)).toEqual({ left: 55, full: true });
  expect(level5.lines.find((line) => line.left === 55)).toEqual({ left: 55, full: false });
  expect(new Set(level4.lines.map((line) => line.left)).size).toBe(level4.lines.length);
});
