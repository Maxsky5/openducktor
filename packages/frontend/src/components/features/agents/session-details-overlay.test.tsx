import { expect, mock, test } from "bun:test";
import type { SideChatRow } from "@openducktor/frontend-core/sessions/side-chats";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  AgentOperationsContext,
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { buildMessage } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import { createHostRuntimeStatusContextValue } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createAgentSessionFixture } from "@/test-utils/shared-test-fixtures";
import {
  ChildTabsContext,
  type SessionChildTabs,
} from "@/features/session-panels/session-child-tabs";
import { createPanelContentFocusStore } from "@/features/session-panels/panel-content-focus";
import { QueryProvider } from "@/test-utils/query-provider";
import { SessionDetailsOverlay } from "./session-details-overlay";

const parent = {
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  workingDirectory: "/repo",
  externalSessionId: "parent",
} as const;
const review = buildMessage("system", "", {
  meta: {
    kind: "subagent",
    partId: "review",
    correlationKey: "review",
    status: "completed",
    description: "Review code",
    externalSessionId: "child",
  },
});

test.each(["Open Subagents tab", "Review code"])(
  "leaves the focus to the tab that %s opens",
  async (name) => {
    const openSubagentsTab = mock(() => {});
    const open = mock(() => {});
    const tabs: SessionChildTabs = {
      contentFocus: createPanelContentFocusStore(),
      parentKey: "parent",
      subagentRoot: { workspaceId: "workspace", parent, chat: null, links: undefined },
      // SAFETY: The overlay reads only the rows of the side chats.
      sideChats: { rows: [] as SideChatRow[] } as SessionChildTabs["sideChats"],
      open,
      openSubagentsTab,
    };
    const store = createAgentSessionsStore("workspace");
    store.replaceSession(createAgentSessionFixture({ ...parent, messages: [review] }));
    const view = render(
      <AgentOperationsContext value={createAgentOperationsFixture()}>
        <HostRuntimeStatusContext value={createHostRuntimeStatusContextValue()}>
          <AgentSessionsContext value={store}>
            <ChildTabsContext value={tabs}>
              <SessionDetailsOverlay workingDirectory="/repo" />
            </ChildTabsContext>
          </AgentSessionsContext>
        </HostRuntimeStatusContext>
      </AgentOperationsContext>,
      { wrapper: QueryProvider },
    );
    const trigger = view.getByTestId("session-details-trigger");
    fireEvent.click(trigger);
    fireEvent.click(await view.findByRole("button", { name: new RegExp(name) }));
    await waitFor(() => expect(view.queryByTestId("session-details-overlay")).toBeNull());
    // The popover gives the focus back in a later task.
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The panel focuses the tab. The button must not take that focus and show its tooltip.
    expect(document.activeElement === trigger).toBe(false);
    expect(view.queryByRole("tooltip")).toBeNull();
    expect(open.mock.calls.length + openSubagentsTab.mock.calls.length).toBe(1);
    view.unmount();
  },
);

test("gives the focus back to its button when the user closes it", async () => {
  const view = render(<SessionDetailsOverlay workingDirectory="/repo" />, {
    wrapper: QueryProvider,
  });
  const trigger = view.getByTestId("session-details-trigger");
  fireEvent.click(trigger);
  fireEvent.keyDown(await view.findByTestId("session-details-overlay"), { key: "Escape" });
  await waitFor(() => expect(document.activeElement === trigger).toBe(true));
  view.unmount();
});
