import type { SubagentRun } from "@openducktor/contracts";
import { subagentChat } from "@openducktor/frontend-core/queries/subagents";
import { subagentLive } from "@openducktor/frontend-core/sessions/subagent-live";
import { AgentChatSendProviders } from "@openducktor/frontend-core/test-support/agent-chat-send-providers";
import { testRunnerWorkspace } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, mock, test } from "bun:test";
import { QueryProvider } from "@/test-utils/query-provider";
import { ChildRunDetails } from "./child-run-details";

const scope = testRunnerWorkspace();
const parent = {
  kind: "workspace_session",
  sessionId: "parent",
  workspaceId: scope.workspaceId,
} as const;
const chat = subagentChat({
  parent,
  title: "Review",
  subagentId: "child",
  child: { ...parent, sessionId: "child" },
  kind: "workspace_session",
  record: workspaceSessionRecord("child"),
});
const run: SubagentRun = {
  title: chat.title,
  subagentId: chat.subagentId,
  runId: "first",
  status: "succeeded",
  startedAt: "2026-03-01T10:00:00Z",
  promptPreview: "Check the change",
  model: { runtimeKind: "claude", runtimeProfileId: "claude", providerId: "team", modelId: "opus" },
  executedModel: "reported-opus",
  delivery: "unknown",
  preview: "Findings",
  waitingFor: [],
  pendingInput: [],
};

async function open(readOnly = false) {
  const stop = mock(async () => undefined);
  const resend = mock(async () => undefined);
  const connection = createTestClientConnection({
    client: { subagentStop: stop, subagentResultResend: resend },
  });
  const store = subagentLive(connection);
  const update = (run: SubagentRun) =>
    store.observe({ ...scope, type: "subagent_run_changed", parent, run });
  update(run);
  update({
    ...run,
    runId: "second",
    status: "waiting",
    startedAt: "2026-03-01T10:01:00Z",
    executedModel: undefined,
    delivery: undefined,
    preview: undefined,
    waitingFor: ["descendants", "approval"],
    pendingInput: [{ kind: "approval", blocking: true, parentCanAnswer: false }],
  });
  render(
    <QueryProvider connection={connection}>
      <AgentChatSendProviders>
        <ChildRunDetails chat={{ ...chat, readOnly }} />
      </AgentChatSendProviders>
    </QueryProvider>,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Run details" }));
  });
  return { update, stop, resend };
}

test("the open child shows separate outcomes and acts on the selected run", async () => {
  const { update, stop, resend } = await open();
  expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "Run details" }));
  const first = within(screen.getByRole("region", { name: "Run 1" }));
  const second = within(screen.getByRole("region", { name: "Run 2" }));
  for (const text of [
    "Claude",
    "Default",
    "Check the change",
    "team · opus",
    "reported-opus",
    "Findings",
    "Delivery unknown",
  ])
    expect(first.getByText(text)).toBeTruthy();
  expect(second.queryByText("reported-opus")).toBeNull();
  expect(second.getByText(/Waiting for subagents/).textContent).toContain("Approval · blocking");
  expect(first.getByText(/can duplicate/)).toBeTruthy();
  expect(resend).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(first.getByRole("button", { name: /Resend result/ }));
  });
  expect(resend).toHaveBeenCalledWith({ ...scope, subagentId: "child", runId: "first" });
  act(() => update({ ...run, delivery: "delivered" }));
  expect(first.queryByRole("button")).toBeNull();
  await act(async () => {
    fireEvent.click(second.getByRole("button", { name: /Stop subagent/ }));
  });
  expect(stop).toHaveBeenCalledWith({ ...scope, subagentId: "child" });
});

test("read-only child details keep the outcomes and omit controls", async () => {
  await open(true);
  const view = within(screen.getByRole("dialog", { name: "Run details" }));
  expect(view.getByText("Findings")).toBeTruthy();
  expect(view.queryByRole("button")).toBeNull();
});
