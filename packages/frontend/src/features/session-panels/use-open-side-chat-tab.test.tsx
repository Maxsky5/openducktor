import { expect, test } from "bun:test";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { openChildPanelTab, type SessionPanelOwner, sideChatEntry } from "./session-panel-layout";
import { useSessionPanelLayoutStore } from "./session-panel-layout-store";
import { useOpenSideChatTab } from "./use-open-side-chat-tab";

const owner: SessionPanelOwner = { kind: "chat", workspaceId: "workspace", sessionId: "parent" };
const parent = {
  kind: "workspace",
  workspaceId: "workspace",
  workspaceSessionId: "parent",
} as const;

const renderOpen = () => {
  const connection = createTestClientConnection({});
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
  );
  const { result } = renderHook(
    () => ({ store: useSessionPanelLayoutStore(), open: useOpenSideChatTab() }),
    { wrapper },
  );
  return result.current;
};

test("opens the bottom panel when it holds the tab of the subagent", () => {
  const { store, open } = renderOpen();
  act(() => {
    store.update(owner, (layout) =>
      openChildPanelTab(layout, "chat", "chat", sideChatEntry("review"), "bottom"),
    );
    store.setBottomState(owner, "closed");
    store.setRightOpen(owner, false);
    open(parent, "review");
  });
  expect(store.readPanels(owner)).toEqual({ right: false, bottom: "open" });
});

test("opens a new tab in the right panel", () => {
  const { store, open } = renderOpen();
  act(() => open(parent, "review"));
  expect(store.readPanels(owner).right).toBe(true);
  expect(store.read(owner).selectedRight.chat).toBe(sideChatEntry("review").id);
});
