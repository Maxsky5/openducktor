import { expect, mock, test } from "bun:test";
import { sideChatRow } from "@openducktor/frontend-core/sessions/side-chat-model";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";
import { fireEvent, render } from "@testing-library/react";
import { SessionChildRows } from "./session-child-list";

test("session details keep the side chat count when folded and its state accessible when open", () => {
  const chat = sideChatRow(
    {
      kind: "workspace_session",
      parent: { kind: "workspace_session", workspaceId: "workspace", sessionId: "parent" },
      record: workspaceSessionRecord("child", {
        generatedTitle: "Check signature",
        lastActivityAt: Date.now(),
      }),
      id: "child",
      used: true,
      readOnly: false,
    },
    undefined,
  );
  const row = { ...chat, state: "waiting_for_input" as const, pendingCount: 2 };
  const open = mock(() => {});
  const view = render(<SessionChildRows inDetails title="Side chats" rows={[row]} onOpen={open} />);
  const toggle = view.getByRole("button", { name: "Side chats 1", expanded: true });
  expect(view.queryByText("Waiting for input")).toBeNull();
  expect(view.getByRole("img", { name: "Waiting for input" })).toBeTruthy();
  expect(view.getByRole("img", { name: "Codex runtime" })).toBeTruthy();
  fireEvent.click(toggle);
  expect(view.getByRole("button", { name: "Side chats 1", expanded: false })).toBe(toggle);
  expect(view.queryByText("Check signature")).toBeNull();
  fireEvent.click(toggle);
  fireEvent.click(
    view.getByRole("button", { name: /Check signature 2 pending requests just now/ }),
  );
  expect(open).toHaveBeenCalledWith(row);
});
