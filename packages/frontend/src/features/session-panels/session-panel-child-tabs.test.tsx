import { AgentSessionsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { sideChatRow } from "@openducktor/frontend-core/sessions/side-chat-model";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";
import {
  buildMessage,
  buildApprovalRequest,
  buildQuestionRequest,
} from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import { createAgentSessionFixture } from "@/test-utils/shared-test-fixtures";
import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { ActiveWorkspaceContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { nativeRow } from "./session-child-rows";
import { expect, spyOn, test } from "bun:test";
import { act, render, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { createSessionPanelFixture } from "@/test-utils/session-panel-fixtures";
import { SessionPanel } from "./session-panel";
import { sideChatEntry } from "./session-panel-layout";

const renderChildPanel = (panel: ReturnType<typeof createSessionPanelFixture>) =>
  render(
    <ActiveWorkspaceContext
      value={{
        activeWorkspace: {
          workspaceId: "workspace",
          workspaceName: "Project",
          checkouts: testWorkspaceRecordCheckouts(),
        },
        setActiveWorkspace: () => {},
      }}
    >
      <button type="button">Elsewhere</button>
      <AgentSessionsContext value={createAgentSessionsStore("workspace")}>
        <SessionPanel model={panel} />
      </AgentSessionsContext>
    </ActiveWorkspaceContext>,
    { wrapper: QueryProvider },
  );

test("opening a side chat focuses its tab without a ring or tooltip, even for a clipped title", async () => {
  const row = sideChatRow(
    {
      kind: "workspace_session",
      parent: { kind: "workspace_session", workspaceId: "workspace", sessionId: "parent" },
      record: workspaceSessionRecord("child", { generatedTitle: "Check signature" }),
      id: "child",
      used: true,
      readOnly: false,
    },
    undefined,
  );
  const tab = { ...sideChatEntry(row.sideChat.id), row };
  const panel = createSessionPanelFixture({ tabs: [tab], selectedTabId: tab.id });
  const view = renderChildPanel(panel);
  const trigger = view.getByRole("tab", { name: "Check signature, Idle, Codex runtime" });
  const focus = spyOn(trigger, "focus");
  Object.defineProperty(view.getByText("Check signature"), "scrollWidth", { value: 240 });
  act(() => panel.contentFocus.request(tab.id));
  await waitFor(() => expect(document.activeElement === trigger).toBe(true));
  expect(focus).toHaveBeenCalledWith({ focusVisible: false });
  expect(view.queryByRole("tooltip")).toBeNull();
  expect(trigger.querySelector("[title]")).toBeNull();
});

test("opening the same child twice focuses its tab on both requests", async () => {
  const row = nativeRow(
    {
      kind: "subagent",
      partId: "review",
      correlationKey: "review",
      status: "running",
      description: "Review code",
      agent: "review",
      externalSessionId: "child",
    },
    {
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: "parent",
    },
  );
  const panel = createSessionPanelFixture({
    panel: "right",
    tabs: [
      { kind: "diffs", id: "diffs" },
      { kind: "subagent", id: "child", parentKey: "parent", row },
    ],
    selectedTabId: "child",
  });
  const view = renderChildPanel(panel);
  try {
    const child = view.getByRole("tab", { name: /Review code, Running, .*Codex/i });
    for (let visit = 0; visit < 2; visit++) {
      act(() => view.getByRole("button", { name: "Elsewhere" }).focus());
      act(() => panel.contentFocus.request("child"));
      await waitFor(() => expect(document.activeElement === child).toBe(true));
      expect(panel.contentFocus.read()).toBeNull();
      expect(view.queryByRole("tooltip")).toBeNull();
    }
  } finally {
    view.unmount();
  }
});

test("opening the Subagents tab from the session details focuses it", async () => {
  const panel = createSessionPanelFixture({
    panel: "right",
    tabs: [
      { kind: "diffs", id: "diffs" },
      { kind: "subagents", id: "subagents" },
    ],
    selectedTabId: "subagents",
  });
  const view = renderChildPanel(panel);
  const tab = view.getByRole("tab", { name: "Subagents" });
  act(() => panel.contentFocus.request("subagents"));
  await waitFor(() => expect(document.activeElement === tab).toBe(true));
  expect(panel.contentFocus.read()).toBeNull();
  view.unmount();
});

test.each(["side chat", "subagent"] as const)(
  "keeps an inactive native tab current while its %s owner is unmounted",
  (kind) => {
    const store = createAgentSessionsStore("workspace");
    const owner = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: kind,
      runtimeKind: "codex",
      workingDirectory: "/repo",
    } as const;
    const target = { ...owner, externalSessionId: "nested" };
    const meta = {
      kind: "subagent",
      partId: "review",
      correlationKey: "review",
      status: "running",
      description: "Review code",
      externalSessionId: target.externalSessionId,
    } as const;
    const ownerSession = createAgentSessionFixture({
      ...owner,
      ...(kind === "side chat"
        ? { sideChatId: "side" }
        : { sessionAssociation: { kind: "unbound" } }),
      messages: [buildMessage("system", "Review", { meta })],
    });
    store.replaceSession(ownerSession);
    const row = nativeRow(meta, owner);
    const tab = { kind: "subagent" as const, id: "nested", parentKey: "root", row };
    const panel = createSessionPanelFixture({
      panel: "right",
      tabs: [{ kind: "diffs", id: "diffs" }, tab],
      selectedTabId: "diffs",
    });
    const mount = () =>
      render(
        <AgentSessionsContext value={store}>
          <SessionPanel model={panel} />
        </AgentSessionsContext>,
        { wrapper: QueryProvider },
      );
    let view = mount();
    try {
      const current = view.getByRole("tab", { name: /Review code, Running/ });
      expect(current.getAttribute("aria-selected")).toBe("false");
      const source = {
        kind: "subagent",
        parentExternalSessionId: owner.externalSessionId,
        childExternalSessionId: target.externalSessionId,
      } as const;
      act(() =>
        store.replaceSession({
          ...ownerSession,
          pendingQuestions: [buildQuestionRequest({ source })],
        }),
      );
      expect(view.getByRole("tab", { name: /Review code, Waiting for input/ })).toBe(current);
      act(() => store.replaceSession(ownerSession));
      expect(view.getByRole("tab", { name: /Review code, Running/ })).toBe(current);
      const childSession = createAgentSessionFixture({
        ...target,
        sessionAssociation: { kind: "unbound" },
      });
      act(() =>
        store.replaceSession({ ...childSession, pendingApprovals: [buildApprovalRequest()] }),
      );
      expect(view.getByRole("tab", { name: /Review code, Waiting for input/ })).toBe(current);
      act(() => {
        store.replaceSession(childSession);
        store.replaceSession(
          createAgentSessionFixture(ownerSession, {
            messages: [
              ...ownerSession.messages.items,
              buildMessage("system", "Complete", {
                id: "finished",
                meta: { ...meta, status: "completed" },
              }),
            ],
          }),
        );
      });
      expect(view.getByRole("tab", { name: /Review code, Done/ })).toBe(current);
      view.unmount();
      view = mount();
      expect(view.getAllByRole("tab", { name: /Review code, Done/ })).toHaveLength(1);
    } finally {
      view.unmount();
    }
  },
);
