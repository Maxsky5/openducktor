import { AgentSessionsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  buildMessage,
  buildApprovalRequest,
  buildQuestionRequest,
} from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import { createAgentSessionFixture } from "@/test-utils/shared-test-fixtures";
import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { ActiveWorkspaceContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { nativeRow } from "./session-child-rows";
import { expect, test } from "bun:test";
import { act, render, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { createSessionPanelFixture } from "@/test-utils/session-panel-fixtures";
import { SessionPanel } from "./session-panel";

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
  const view = render(
    <ActiveWorkspaceContext
      value={{
        activeWorkspace: {
          workspaceId: "workspace",
          workspaceName: "Project",
          checkout: testWorkspaceRecordCheckout(),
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
  try {
    const child = view.getByRole("tab", { name: /Review code, Running, .*Codex/i });
    for (let visit = 0; visit < 2; visit++) {
      act(() => view.getByRole("button", { name: "Elsewhere" }).focus());
      act(() => panel.contentFocus.request("child"));
      await waitFor(() => expect(document.activeElement === child).toBe(true));
      expect(panel.contentFocus.read()).toBeNull();
    }
  } finally {
    view.unmount();
  }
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
