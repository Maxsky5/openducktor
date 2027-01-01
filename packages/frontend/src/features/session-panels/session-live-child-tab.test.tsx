import type { SubagentLink, SubagentRun } from "@openducktor/contracts";
import { subagentChat } from "@openducktor/frontend-core/queries/subagents";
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
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";
import { act, render, waitFor } from "@testing-library/react";
import { expect, mock, test } from "bun:test";
import { QueryProvider } from "@/test-utils/query-provider";
import { createAgentSessionFixture } from "@/test-utils/shared-test-fixtures";
import { ChildTabsContext, type SessionChildTabs } from "./session-child-tabs";
import { ChildTabStates, LiveChildTab } from "./session-live-child-tab";
import { type ResolvedPanelTab, sideChatEntry } from "./session-panel-layout";
import { panelTabPresentation } from "./session-panel-tab-presentation";

const scope = testRunnerWorkspace();
const chatRef = (sessionId: string) => ({
  kind: "workspace_session" as const,
  workspaceId: scope.workspaceId,
  sessionId,
});
const linkOf = (subagentId: string, parent: string): SubagentLink => ({
  kind: "workspace_session" as const,
  parent: chatRef(parent),
  child: chatRef(subagentId),
  subagentId,
  title: `Review ${subagentId}`,
  record: workspaceSessionRecord(subagentId),
});
const runOf = (subagentId: string, status: SubagentRun["status"]): SubagentRun => ({
  title: `Review ${subagentId}`,
  subagentId,
  runId: `run-${subagentId}`,
  status,
  startedAt: "2026-03-01T10:00:00Z",
  endedAt: "2026-03-01T10:01:00Z",
  promptPreview: "Check the change",
  model: { runtimeKind: "codex", runtimeProfileId: "codex", providerId: "openai", modelId: "gpt" },
  waitingFor: [],
  pendingInput: [],
});

/** Renders the tabs of these subagents, as the strip of a panel does. */
const renderTabs = (
  subagentIds: readonly string[],
  links: SubagentLink[],
  runs: [string, SubagentRun][],
) => {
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
  const panelTabs = subagentIds.map((id): ResolvedPanelTab => {
    const row = sideChatRow(
      chats.find((chat) => chat.id === id)!,
      undefined,
    );
    return { ...sideChatEntry(id), row };
  });
  const tabRendered = mock((_label: string) => {});
  const show = (live: ResolvedPanelTab) => {
    const { ariaLabel } = panelTabPresentation(live);
    tabRendered(ariaLabel);
    return <p>{ariaLabel}</p>;
  };
  const view = render(
    <QueryProvider connection={connection}>
      <AgentOperationsContext
        value={createAgentOperationsFixture({ readSessionSubagentHistory: async () => [] })}
      >
        <AgentSessionsContext value={store}>
          <HostRuntimeStatusContext value={createHostRuntimeStatusContextValue()}>
            <ChildTabsContext value={tabs}>
              <ChildTabStates tabs={panelTabs}>
                {panelTabs.map((tab) => (
                  <LiveChildTab key={tab.id} tab={tab}>
                    {show}
                  </LiveChildTab>
                ))}
              </ChildTabStates>
            </ChildTabsContext>
          </HostRuntimeStatusContext>
        </AgentSessionsContext>
      </AgentOperationsContext>
    </QueryProvider>,
  );
  return { ...view, report, tabRendered };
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

test("a run renders only the tab of its own subagent", async () => {
  const { report, tabRendered, ...view } = renderTabs(
    ["a", "b"],
    [linkOf("a", "root"), linkOf("b", "root"), linkOf("c", "root")],
    [
      ["root", runOf("a", "active")],
      ["root", runOf("b", "active")],
      ["root", runOf("c", "active")],
    ],
  );
  await waitFor(() => expect(view.getByText("Chat b, Running")).toBeTruthy());
  tabRendered.mockClear();
  act(() => report("root", runOf("c", "succeeded")));
  expect(tabRendered).not.toHaveBeenCalled();
  act(() => report("root", runOf("a", "succeeded")));
  expect(tabRendered.mock.calls).toEqual([["Chat a, Done"]]);
  expect(view.getByText("Chat b, Running")).toBeTruthy();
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
