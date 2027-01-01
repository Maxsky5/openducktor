import { expect, mock, test } from "bun:test";
import { upsertSessionMessage } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import { subagentLive } from "@openducktor/frontend-core/sessions/subagent-live";
import { testRunnerWorkspace } from "@openducktor/frontend-core/test-support/runner-fixture";
import type { HandoffLink, SubagentRun } from "@openducktor/contracts";
import type { ReactNode } from "react";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  AgentOperationsContext,
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { buildMessage } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import {
  createHostRuntimeStatusContextValue,
  createSettingsSnapshotFixture,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import {
  subagentHistoryOf,
  subagentRunOf,
} from "@openducktor/frontend-core/test-support/subagent-tree-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { handoffNativeSessionOf } from "@openducktor/frontend-core/lib/agent-session-identity";
import type { AgentSessionHistoryMessage } from "@openducktor/core";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { createAgentSessionFixture } from "@/test-utils/shared-test-fixtures";
import { useDirectSubagentRows, useSessionChildTabs } from "./session-child-tabs";

const chat = { kind: "workspace_session", workspaceId: "workspace", sessionId: "parent" } as const;

/** Renders the hook of the page that shows the session, and counts its renders. */
const renderPage = async (
  readSessionHistory: () => Promise<AgentSessionHistoryMessage[]> = async () => [],
) => {
  const store = createAgentSessionsStore(chat.workspaceId);
  const session = createAgentSessionFixture({ messages: [buildMessage("user", "Parent")] });
  store.replaceSession(session);
  const connection = createTestClientConnection({
    client: {
      subagentsList: async () => [],
      sideChatsList: async () => [],
      workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
    },
  });
  const operations = createAgentOperationsFixture({ readSessionHistory });
  const runtime = createHostRuntimeStatusContextValue();
  const pageRendered = mock(() => {});
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryProvider connection={connection}>
      <AgentOperationsContext value={operations}>
        <HostRuntimeStatusContext value={runtime}>
          <AgentSessionsContext value={store}>{children}</AgentSessionsContext>
        </HostRuntimeStatusContext>
      </AgentOperationsContext>
    </QueryProvider>
  );
  const page = renderHook(
    () => {
      pageRendered();
      return useSessionChildTabs(chat, session, false);
    },
    { wrapper },
  );
  await act(async () => {});
  return { store, session, connection, wrapper, page, pageRendered };
};

test("a change of a subagent renders the view of its rows, not the page", async () => {
  const { store, session, wrapper, page, pageRendered } = await renderPage();
  const list = renderHook(() => useDirectSubagentRows(page.result.current.subagentRoot!), {
    wrapper,
  });
  await act(async () => {});
  const rendersBefore = pageRendered.mock.calls.length;
  const show = (status: "running" | "completed") =>
    act(() => {
      store.updateSession(session, (current) => ({
        ...current,
        messages: upsertSessionMessage(
          current,
          buildMessage("system", "", {
            id: "subagent",
            meta: { kind: "subagent", partId: "a", correlationKey: "a", status },
          }),
        ),
      }));
    });
  show("running");
  expect(list.result.current.map(({ state }) => state)).toEqual(["running"]);
  show("completed");
  expect(list.result.current.map(({ state }) => state)).toEqual(["done"]);
  expect(pageRendered.mock.calls.length).toBe(rendersBefore);
  list.unmount();
  page.unmount();
});

test("a progress report of an OpenDucktor subagent does not render the page", async () => {
  const { connection, page, pageRendered } = await renderPage();
  const report = (change: Partial<SubagentRun>) =>
    act(() =>
      subagentLive(connection).observe({
        ...testRunnerWorkspace(chat.workspaceId),
        type: "subagent_run_changed",
        parent: chat,
        run: subagentRunOf("review", change),
      }),
    );
  report({ status: "active" });
  expect(page.result.current.sideChats.canStopDelegation).toBe(true);
  const rendersBefore = pageRendered.mock.calls.length;
  report({ status: "waiting", preview: "Half done" });
  expect(pageRendered.mock.calls.length).toBe(rendersBefore);
  report({ status: "succeeded", delivery: "delivered" });
  expect(page.result.current.sideChats.canStopDelegation).toBe(false);
  page.unmount();
});

test("the rows include the subagents from before a handoff while the chat has earlier pages", async () => {
  const { store, session, wrapper, page } = await renderPage(async () => subagentHistoryOf("old"));
  act(() => {
    store.updateSession(session, (current) => ({
      ...current,
      historyPagination: {
        hasEarlier: true,
        nextBeforeMessageId: "earlier",
        loadingEarlier: false,
        earlierError: null,
      },
    }));
  });
  const from = {
    runtimeKind: "claude",
    externalSessionId: "before",
    workingDirectory: "/repo",
  } as const;
  const link: HandoffLink = {
    runnerId: session.runnerId,
    from,
    to: handoffNativeSessionOf(session),
    firstMessageId: "first",
    partialHistory: false,
  };
  const pageRoot = page.result.current.subagentRoot!;
  const sessionScope = { kind: "repository", workspaceId: chat.workspaceId } as const;
  const root = { ...pageRoot, links: [link], parent: { ...pageRoot.parent, sessionScope } };
  const list = renderHook(() => useDirectSubagentRows(root), { wrapper });
  await waitFor(() => expect(list.result.current.map(({ title }) => title)).toEqual(["Task old"]));
  list.unmount();
  page.unmount();
});
