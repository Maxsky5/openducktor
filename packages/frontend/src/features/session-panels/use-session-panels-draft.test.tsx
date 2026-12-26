import { beforeEach, expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { createTerminalSessionsFixture } from "@/test-utils/session-panel-fixtures";
import { type SessionPanelOwner, sessionPanelOwnerKey } from "./session-panel-layout";
import { startTestConnection, wrapper } from "./session-panels-test-harness";
import { useSessionPanels } from "./use-session-panels";

beforeEach(startTestConnection);

const OWNER: SessionPanelOwner = { kind: "chat", workspaceId: "ws-1", sessionId: "draft-1" };
const TERMINALS = createTerminalSessionsFixture({ scopeKey: sessionPanelOwnerKey(OWNER) });

/** The page shows a draft, then its session while it starts, then the ready session. */
type Phase = "draft" | "starting" | "ready";
const renderDraft = () =>
  renderHook(
    ({ phase }: { phase: Phase }) =>
      useSessionPanels({
        owner: OWNER,
        selectionKey: "chat",
        terminals: TERMINALS,
        deferRightReveal: phase !== "ready",
      }),
    { initialProps: { phase: "draft" }, wrapper },
  );

test("the panels of a draft start closed, and the right panel slides in with the ready session", () => {
  const view = renderDraft();
  const right = () => view.result.current.right;
  expect(right().isVisible).toBe(false);
  expect(view.result.current.bottomToggle.isOpen).toBe(false);

  view.rerender({ phase: "starting" });
  expect(right().isVisible).toBe(false);
  view.rerender({ phase: "ready" });
  expect(right().presence).toBe("opening");
  expect(view.result.current.bottomToggle.isOpen).toBe(false);
  view.unmount();
});

test("a right panel that the user opened in the draft stays open through the start", () => {
  const view = renderDraft();
  act(() => view.result.current.rightToggle?.onToggle());
  act(() => view.result.current.right.onSettled());
  expect(view.result.current.right.presence).toBe("open");
  for (const phase of ["starting", "ready"] as const) {
    view.rerender({ phase });
    expect(view.result.current.right.presence).toBe("open");
  }
  view.unmount();
});

test("a right panel that the user closed in the draft stays closed in the session", () => {
  const view = renderDraft();
  act(() => view.result.current.rightToggle?.onToggle());
  act(() => view.result.current.rightToggle?.onToggle());
  act(() => view.result.current.right.onSettled());
  view.rerender({ phase: "starting" });
  view.rerender({ phase: "ready" });
  expect(view.result.current.right.isVisible).toBe(false);
  view.unmount();
});

test("the first toggle opens the right panel while the session starts", () => {
  const view = renderDraft();
  view.rerender({ phase: "starting" });
  act(() => view.result.current.rightToggle?.onToggle());
  expect(view.result.current.right.isVisible).toBe(true);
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
