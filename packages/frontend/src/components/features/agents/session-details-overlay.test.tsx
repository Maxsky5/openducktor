import { expect, mock, test } from "bun:test";
import type { SideChatRow } from "@openducktor/frontend-core/sessions/side-chats";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { nativeRow } from "@/features/session-panels/session-child-rows";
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
const row = nativeRow(
  {
    kind: "subagent",
    partId: "review",
    correlationKey: "review",
    status: "completed",
    description: "Review code",
    externalSessionId: "child",
  },
  parent,
);

test.each(["Open Subagents tab", "Review code"])(
  "leaves the focus to the tab that %s opens",
  async (name) => {
    const openSubagentsTab = mock(() => {});
    const open = mock(() => {});
    const tabs: SessionChildTabs = {
      contentFocus: createPanelContentFocusStore(),
      parentKey: "parent",
      subagentRoot: null,
      nativeRows: [row],
      // SAFETY: The overlay reads only the rows of the side chats.
      sideChats: { rows: [] as SideChatRow[] } as SessionChildTabs["sideChats"],
      open,
      openSubagentsTab,
    };
    const view = render(
      <ChildTabsContext value={tabs}>
        <SessionDetailsOverlay workingDirectory="/repo" />
      </ChildTabsContext>,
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
