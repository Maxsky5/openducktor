import { expect, mock, test } from "bun:test";
import { upsertSessionMessage } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import { subagentLive } from "@openducktor/frontend-core/sessions/subagent-live";
import { testRunnerWorkspace } from "@openducktor/frontend-core/test-support/runner-fixture";
import type { SubagentRun } from "@openducktor/contracts";
import type { ReactNode } from "react";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  AgentOperationsContext,
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { buildMessage } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import { createHostRuntimeStatusContextValue } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, renderHook } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { createAgentSessionFixture } from "@/test-utils/shared-test-fixtures";
import { useDirectSubagentRows, useSessionChildTabs } from "./session-child-tabs";

const chat = { kind: "workspace_session", workspaceId: "workspace", sessionId: "parent" } as const;

const run: SubagentRun = {
  title: "Review",
  subagentId: "review",
  runId: "run-review",
  status: "active",
  startedAt: "2026-03-01T10:00:00Z",
  promptPreview: "Check the change",
  model: { runtimeKind: "codex", runtimeProfileId: "codex", providerId: "openai", modelId: "gpt" },
  waitingFor: [],
  pendingInput: [],
};

/** Renders the hook of the page that shows the session, and counts its renders. */
const renderPage = async () => {
  const store = createAgentSessionsStore(chat.workspaceId);
  const session = createAgentSessionFixture({ messages: [buildMessage("user", "Parent")] });
  store.replaceSession(session);
  const connection = createTestClientConnection({
    client: { subagentsList: async () => [], sideChatsList: async () => [] },
  });
  const operations = createAgentOperationsFixture();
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
  const list = renderHook(() => useDirectSubagentRows(page.result.current.subagentRoot), {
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
        run: { ...run, ...change },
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
