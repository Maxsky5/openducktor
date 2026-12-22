import type { SubagentLink, SubagentRun } from "@openducktor/contracts";
import { subagentChat } from "@openducktor/frontend-core/queries/subagents";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  AgentOperationsContext,
  AgentSessionsContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { childTree, sideChatRow } from "@openducktor/frontend-core/sessions/side-chat-model";
import { subagentLive } from "@openducktor/frontend-core/sessions/subagent-live";
import { managedRunMessage } from "@openducktor/frontend-core/sessions/transcript/managed-subagents";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import { testRunnerWorkspace } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createSettingsSnapshotFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";
import { render, waitFor } from "@testing-library/react";
import { expect, test } from "bun:test";
import { QueryProvider } from "@/test-utils/query-provider";
import { nativeRow } from "./session-child-rows";
import { ChildTabsContext, type SessionChildTabs } from "./session-child-tabs";
import { LiveChildTab } from "./session-live-child-tab";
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

const renderTab = (subagentId: string, links: SubagentLink[], runs: [string, SubagentRun][]) => {
  const connection = createTestClientConnection({
    client: {
      subagentsList: async () => links,
      workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
    },
  });
  for (const [parent, run] of runs) {
    subagentLive(connection).observe({
      ...scope,
      type: "subagent_run_changed",
      parent: chatRef(parent),
      run,
    });
  }
  const chats = links.map(subagentChat);
  const root = {
    runnerId: scope.runnerId,
    runtimeKind: "codex" as const,
    workingDirectory: "/repo",
    externalSessionId: "root",
  };
  const nativeRows = runs
    .filter(([parent]) => parent === "root")
    .map(([, run]) => {
      const { meta } = managedRunMessage(run);
      return nativeRow({ ...meta, externalSessionId: run.subagentId }, root);
    });
  // SAFETY: A tab reads only its rows, the chat tree, and the parent session.
  const tabs = {
    nativeRows,
    subagentRoot: null,
    sideChats: { tree: childTree(chats) } as SessionChildTabs["sideChats"],
  } as SessionChildTabs;
  // The session of an ended subagent is idle.
  const row = sideChatRow(
    chats.find((chat) => chat.id === subagentId)!,
    undefined,
  );
  const tab: ResolvedPanelTab = { ...sideChatEntry(subagentId), row };
  return render(
    <QueryProvider connection={connection}>
      <AgentOperationsContext
        value={createAgentOperationsFixture({ readSessionSubagentHistory: async () => [] })}
      >
        <AgentSessionsContext value={createAgentSessionsStore(scope.workspaceId)}>
          <ChildTabsContext value={tabs}>
            <LiveChildTab tab={tab}>
              {(live) => <p>{panelTabPresentation(live).ariaLabel}</p>}
            </LiveChildTab>
          </ChildTabsContext>
        </AgentSessionsContext>
      </AgentOperationsContext>
    </QueryProvider>,
  );
};

test.each([
  ["succeeded", "Done"],
  ["failed", "Failed"],
  ["cancelled", "Cancelled"],
] as const)("the tab of a %s OpenDucktor subagent shows %s, not Idle", (status, label) => {
  const view = renderTab("a", [linkOf("a", "root")], [["root", runOf("a", status)]]);
  expect(view.getByText(`Chat a, ${label}`)).toBeTruthy();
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
