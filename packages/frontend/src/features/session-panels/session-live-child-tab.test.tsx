import type { SubagentLink, SubagentRun } from "@openducktor/contracts";
import { subagentChat } from "@openducktor/frontend-core/queries/subagents";
import { upsertSessionMessage } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import { buildMessage } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { nativeRow } from "./session-child-rows";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  AgentOperationsContext,
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { childTree, sideChatRow } from "@openducktor/frontend-core/sessions/side-chat-model";
import { subagentLive } from "@openducktor/frontend-core/sessions/subagent-live";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import { testRunnerWorkspace } from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  createHostRuntimeStatusContextValue,
  createSettingsSnapshotFixture,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  subagentLinkOf,
  subagentRunOf,
  workspaceChatOf,
} from "@openducktor/frontend-core/test-support/subagent-tree-fixture";
import { act, render, waitFor } from "@testing-library/react";
import { expect, mock, test } from "bun:test";
import type { PropsWithChildren } from "react";
import {
  createSessionPanelFixture,
  createSessionPanelsFixture,
} from "@/test-utils/session-panel-fixtures";
import { createPanelContentFocusStore } from "./panel-content-focus";
import type { PanelPresence } from "./panel-presence";
import { SessionViewShownContext } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { SessionPanel } from "./session-panel";
import { BottomPanelSplit } from "./session-panel-split";
import { SessionPanelsRoot } from "./session-panels-root";
import { QueryProvider } from "@/test-utils/query-provider";
import { createAgentSessionFixture } from "@/test-utils/shared-test-fixtures";
import { ChildTabsContext, type SessionChildTabs } from "./session-child-tabs";
import { ChildTabStates, LiveChildTab } from "./session-live-child-tab";
import { type ResolvedPanelTab, sideChatEntry } from "./session-panel-layout";
import { panelTabPresentation } from "./session-panel-tab-presentation";

const scope = testRunnerWorkspace();
const chatRef = (sessionId: string) => workspaceChatOf(sessionId, scope.workspaceId);
const linkOf = (subagentId: string, parent: string) =>
  subagentLinkOf(subagentId, parent, scope.workspaceId);
const runOf = (subagentId: string, status: SubagentRun["status"]) =>
  subagentRunOf(subagentId, { status, endedAt: "2026-03-01T10:01:00Z" });

/** The providers of a session page whose subagents have these links and runs. */
const createPage = (links: SubagentLink[], runs: [string, SubagentRun][]) => {
  const connection = createTestClientConnection({
    client: {
      subagentsList: async () => links,
      workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
    },
  });
  const report = (parent: string, run: SubagentRun) =>
    subagentLive(connection).observe({
      ...scope,
      type: "subagent_run_changed",
      parent: chatRef(parent),
      run,
    });
  for (const [parent, run] of runs) report(parent, run);
  const chats = links.map(subagentChat);
  const root = {
    runnerId: scope.runnerId,
    runtimeKind: "codex" as const,
    workingDirectory: "/repo",
    externalSessionId: "root",
  };
  const store = createAgentSessionsStore(scope.workspaceId);
  // Without runs, the parent session has not loaded.
  if (runs.length > 0) store.replaceSession(createAgentSessionFixture({ ...root, messages: [] }));
  // SAFETY: A tab reads only the subagents of the parent session and the chat tree.
  const tabs = {
    subagentRoot: {
      workspaceId: scope.workspaceId,
      parent: root,
      chat: chatRef("root"),
      links: undefined,
    },
    sideChats: { tree: childTree(chats) } as SessionChildTabs["sideChats"],
  } as SessionChildTabs;
  // The session of an ended subagent is idle.
  const panelTab = (id: string): ResolvedPanelTab => {
    const row = sideChatRow(
      chats.find((chat) => chat.id === id)!,
      undefined,
    );
    return { ...sideChatEntry(id), row };
  };
  const operations = createAgentOperationsFixture({ readSessionSubagentHistory: async () => [] });
  const runtimeStatus = createHostRuntimeStatusContextValue();
  const Providers = ({ children }: PropsWithChildren) => (
    <QueryProvider connection={connection}>
      <AgentOperationsContext value={operations}>
        <AgentSessionsContext value={store}>
          <HostRuntimeStatusContext value={runtimeStatus}>
            <ChildTabsContext value={tabs}>{children}</ChildTabsContext>
          </HostRuntimeStatusContext>
        </AgentSessionsContext>
      </AgentOperationsContext>
    </QueryProvider>
  );
  /** The observers of each subagent history read. */
  const historyObservers = () =>
    connection.queryClient
      .getQueryCache()
      .findAll({ queryKey: ["agent-session-subagents"] })
      .map((query) => query.getObserversCount());
  return { Providers, panelTab, report, historyObservers, tabs };
};

/** Renders the tabs of these subagents, as the strip of a panel does. */
const renderTabs = (
  subagentIds: readonly string[],
  links: SubagentLink[],
  runs: [string, SubagentRun][],
) => {
  const { Providers, panelTab, ...page } = createPage(links, runs);
  const panelTabs = subagentIds.map(panelTab);
  const tabRendered = mock((_label: string) => {});
  const show = (live: ResolvedPanelTab) => {
    const { ariaLabel } = panelTabPresentation(live);
    tabRendered(ariaLabel);
    return <p>{ariaLabel}</p>;
  };
  const view = render(
    <ChildTabStates shownTabs={panelTabs}>
      {panelTabs.map((tab) => (
        <LiveChildTab key={tab.id} tab={tab}>
          {show}
        </LiveChildTab>
      ))}
    </ChildTabStates>,
    { wrapper: Providers },
  );
  return { ...view, ...page, tabRendered };
};

const renderTab = (subagentId: string, links: SubagentLink[], runs: [string, SubagentRun][]) =>
  renderTabs([subagentId], links, runs);

test.each([
  ["succeeded", "Done"],
  ["failed", "Failed"],
  ["cancelled", "Cancelled"],
] as const)("the tab of a %s OpenDucktor subagent shows %s, not Idle", async (status, label) => {
  const view = renderTab("a", [linkOf("a", "root")], [["root", runOf("a", status)]]);
  await waitFor(() => expect(view.getByText(`Chat a, ${label}`)).toBeTruthy());
});

test.each([
  // The page session is in the store, so its tabs start no history read.
  ["the page session", "root", [], []],
  ["another subagent", "p", [linkOf("p", "root")], [1]],
] as const)(
  "a run of %s renders only the tab of its own subagent",
  async (_name, parent, parentLinks, observers) => {
    const { report, tabRendered, historyObservers, ...view } = renderTabs(
      ["a", "b"],
      [...parentLinks, linkOf("a", parent), linkOf("b", parent), linkOf("c", parent)],
      [
        [parent, runOf("a", "active")],
        [parent, runOf("b", "active")],
        [parent, runOf("c", "active")],
      ],
    );
    await waitFor(() => expect(view.getByText("Chat b, Running")).toBeTruthy());
    await act(async () => {});
    // Both tabs share one reader of their parent.
    expect(historyObservers()).toEqual([...observers]);
    tabRendered.mockClear();
    act(() => report(parent, runOf("c", "succeeded")));
    expect(tabRendered).not.toHaveBeenCalled();
    act(() => report(parent, runOf("a", "succeeded")));
    expect(tabRendered.mock.calls).toEqual([["Chat a, Done"]]);
    expect(view.getByText("Chat b, Running")).toBeTruthy();
  },
);

test("a tab shows no state while the page has no session, such as during a handoff", async () => {
  const { Providers, panelTab, tabs } = createPage(
    [linkOf("a", "root")],
    [["root", runOf("a", "active")]],
  );
  const tab = panelTab("a");
  const page = (subagentRoot: SessionChildTabs["subagentRoot"]) => (
    <ChildTabsContext value={{ ...tabs, subagentRoot }}>
      <ChildTabStates shownTabs={[tab]}>
        <LiveChildTab tab={tab}>
          {(live) => <p>{panelTabPresentation(live).ariaLabel}</p>}
        </LiveChildTab>
      </ChildTabStates>
    </ChildTabsContext>
  );
  const view = render(page(tabs.subagentRoot), { wrapper: Providers });
  await waitFor(() => expect(view.getByText("Chat a, Running")).toBeTruthy());
  view.rerender(page(null));
  expect(view.getByText("Chat a")).toBeTruthy();
  view.rerender(page(tabs.subagentRoot));
  expect(view.getByText("Chat a, Running")).toBeTruthy();
});

test("a closed bottom panel follows no subagent, and shows the current rows when it opens", async () => {
  const { Providers, panelTab, report, historyObservers } = createPage(
    [linkOf("a", "root"), linkOf("b", "a")],
    [
      ["root", runOf("a", "active")],
      ["a", runOf("b", "active")],
    ],
  );
  const contentFocus = createPanelContentFocusStore();
  const splitIds = { group: "bottom-split", main: "bottom-main", panel: "bottom-panel" };
  const page = (presence: PanelPresence) => {
    const bottom = createSessionPanelFixture({
      panel: "bottom",
      presence,
      tabs: [{ kind: "subagents", id: "subagents" }, panelTab("a"), panelTab("b")],
      selectedTabId: "subagents",
      contentFocus,
    });
    return (
      <SessionPanelsRoot panels={createSessionPanelsFixture({ bottom })}>
        <BottomPanelSplit ids={splitIds} model={bottom} className="" mainClassName="">
          <p>Chat</p>
        </BottomPanelSplit>
      </SessionPanelsRoot>
    );
  };
  const view = render(page("open"), { wrapper: Providers });
  await waitFor(() => {
    expect(view.getAllByRole("treeitem", { name: /Running/ })).toHaveLength(2);
    expect(view.getByRole("tab", { name: /Chat b, Running/ })).toBeTruthy();
  });
  await act(async () => {});
  expect(historyObservers()).toContain(1);
  // The list stays live while the panel moves.
  view.rerender(page("closing"));
  expect(historyObservers()).toContain(1);

  view.rerender(page("closed"));
  await act(async () => {});
  expect(historyObservers().every((count) => count === 0)).toBe(true);
  expect(view.queryAllByRole("tab", { hidden: true })).toEqual([]);
  const list = view.getByRole("tree", { hidden: true });
  const closedList = list.innerHTML;
  act(() => report("root", runOf("a", "succeeded")));
  act(() => report("a", runOf("b", "succeeded")));
  expect(list.innerHTML).toBe(closedList);

  view.rerender(page("opening"));
  expect(view.getAllByRole("treeitem", { name: /Completed/ })).toHaveLength(2);
  expect(view.getByRole("tree")).toBe(list);
  expect(view.getByRole("tab", { name: /Chat a, Done/ })).toBeTruthy();
  expect(view.getByRole("tab", { name: /Chat b, Done/ })).toBeTruthy();
});

test("a session that is not on screen follows no subagent, and shows the current rows on return", async () => {
  const { Providers, panelTab, report, historyObservers } = createPage(
    [linkOf("a", "root"), linkOf("b", "a")],
    [
      ["root", runOf("a", "active")],
      ["a", runOf("b", "active")],
    ],
  );
  const right = createSessionPanelFixture({
    tabs: [{ kind: "subagents", id: "subagents" }, panelTab("a"), panelTab("b")],
    selectedTabId: "subagents",
  });
  const panels = createSessionPanelsFixture({ right });
  const page = (isShown: boolean) => (
    <SessionViewShownContext value={isShown}>
      <SessionPanelsRoot panels={panels}>
        <SessionPanel model={right} />
      </SessionPanelsRoot>
    </SessionViewShownContext>
  );
  const view = render(page(true), { wrapper: Providers });
  await waitFor(() => {
    expect(view.getAllByRole("treeitem", { name: /Running/ })).toHaveLength(2);
    expect(view.getByRole("tab", { name: /Chat b, Running/ })).toBeTruthy();
  });
  await act(async () => {});
  view.rerender(page(false));
  await act(async () => {});
  expect(historyObservers().every((count) => count === 0)).toBe(true);
  const hidden = view.container.innerHTML;
  act(() => report("root", runOf("a", "succeeded")));
  act(() => report("a", runOf("b", "succeeded")));
  expect(view.container.innerHTML).toBe(hidden);

  view.rerender(page(true));
  expect(view.getAllByRole("treeitem", { name: /Completed/ })).toHaveLength(2);
  expect(view.getByRole("tab", { name: /Chat a, Done/ })).toBeTruthy();
  expect(view.getByRole("tab", { name: /Chat b, Done/ })).toBeTruthy();
});

test("the tab of a native subagent renders only when its own subagent changes", () => {
  const owner = {
    runnerId: scope.runnerId,
    runtimeKind: "codex",
    workingDirectory: "/repo",
    externalSessionId: "root",
  } as const;
  const metaOf = (id: string, status: "running" | "completed") =>
    ({
      kind: "subagent",
      partId: id,
      correlationKey: id,
      status,
      description: `Task ${id}`,
      externalSessionId: id,
    }) as const;
  const messageOf = (id: string, status: "running" | "completed") =>
    buildMessage("system", "", { id, meta: metaOf(id, status) });
  const store = createAgentSessionsStore(scope.workspaceId);
  store.replaceSession(
    createAgentSessionFixture({
      ...owner,
      messages: [messageOf("a", "running"), messageOf("b", "running")],
    }),
  );
  const tabRendered = mock((_label: string) => {});
  const show = (live: ResolvedPanelTab) => {
    tabRendered(panelTabPresentation(live).ariaLabel);
    return <></>;
  };
  render(
    <AgentSessionsContext value={store}>
      {["a", "b"].map((id) => (
        <LiveChildTab
          key={id}
          tab={{
            kind: "subagent",
            id,
            parentKey: "root",
            row: nativeRow(metaOf(id, "running"), owner),
          }}
        >
          {show}
        </LiveChildTab>
      ))}
    </AgentSessionsContext>,
  );
  const update = (message: AgentChatMessage) =>
    act(() => {
      store.updateSession(owner, (session) => ({
        ...session,
        messages: upsertSessionMessage(session, message),
      }));
    });
  tabRendered.mockClear();
  update(buildMessage("assistant", "Streamed", { id: "text" }));
  update(buildMessage("assistant", "Streamed text", { id: "text" }));
  expect(tabRendered).not.toHaveBeenCalled();
  update(messageOf("a", "completed"));
  expect(tabRendered.mock.calls).toEqual([["Task a, Done"]]);
});

test("the tab of a deeper OpenDucktor subagent takes its state from its own parent", async () => {
  const view = renderTab(
    "b",
    [linkOf("a", "root"), linkOf("b", "a")],
    [
      ["root", runOf("a", "failed")],
      ["a", runOf("b", "succeeded")],
    ],
  );
  await waitFor(() => expect(view.getByText("Chat b, Done")).toBeTruthy());
});

test("a tab shows no state while the parent of its subagent loads", async () => {
  const direct = renderTab("a", [linkOf("a", "root")], []);
  expect(direct.getByText("Chat a")).toBeTruthy();
  direct.unmount();
  const nested = renderTab("b", [linkOf("a", "root"), linkOf("b", "a")], []);
  expect(nested.getByText("Chat b")).toBeTruthy();
  await waitFor(() => expect(nested.getByText("Chat b, Unconfirmed")).toBeTruthy());
});
