import { beforeEach, expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { createTerminalSessionsFixture } from "@/test-utils/session-panel-fixtures";
import { type SessionPanelOwner, sessionPanelOwnerKey } from "./session-panel-layout";
import { startTestConnection, wrapper } from "./session-panels-test-harness";
import { useSessionPanels } from "./use-session-panels";

beforeEach(startTestConnection);

const OWNER: SessionPanelOwner = { kind: "chat", workspaceId: "ws-1", sessionId: "draft-1" };
const TERMINALS = createTerminalSessionsFixture({ scopeKey: sessionPanelOwnerKey(OWNER) });

/** The session keeps the owner of its draft, so its start changes no panel input. */
const renderDraft = () =>
  renderHook(() => useSessionPanels({ owner: OWNER, selectionKey: "chat", terminals: TERMINALS }), {
    wrapper,
  });

test("the panels of a chat stay closed until the user opens them", () => {
  const view = renderDraft();
  expect(view.result.current.right.isVisible).toBe(false);
  expect(view.result.current.bottomToggle.isOpen).toBe(false);

  act(() => view.result.current.rightToggle?.onToggle());
  expect(view.result.current.right.isVisible).toBe(true);
  view.unmount();
});

test("the choice of the user stays after a remount of the chat", () => {
  const first = renderDraft();
  act(() => first.result.current.rightToggle?.onToggle());
  first.unmount();
  const second = renderDraft();
  expect(second.result.current.right.presence).toBe("open");
  act(() => second.result.current.rightToggle?.onToggle());
  second.unmount();
  const third = renderDraft();
  expect(third.result.current.right.isVisible).toBe(false);
  third.unmount();
});

test("a chat starts with the Diffs tab only", () => {
  const view = renderDraft();
  act(() => view.result.current.rightToggle?.onToggle());
  expect(view.result.current.right.tabs.map((tab) => tab.id)).toEqual(["diffs"]);
  expect(view.result.current.right.launcher.map((item) => item.kind)).toContain("files");
  view.unmount();
});

test("a draft offers no side chat and no Subagents tab", () => {
  const view = renderDraft();
  act(() => view.result.current.rightToggle?.onToggle());
  const kinds = view.result.current.right.launcher.map((item) => item.kind);
  expect(kinds).not.toContain("side_chat");
  expect(kinds).not.toContain("subagents");
  view.unmount();
});
