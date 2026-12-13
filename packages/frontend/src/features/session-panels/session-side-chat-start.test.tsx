import { expect, mock, test } from "bun:test";
import type { SideChatStartResult } from "@openducktor/contracts";
import { sideChatInventoryOptions } from "@openducktor/frontend-core/queries/side-chats";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import { createHostRuntimeStatusContextValue } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import {
  AgentOperationsContext,
  HostRuntimeStatusContext,
  AgentSessionsContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import { buildMessage } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { createTerminalSessionsFixture } from "@/test-utils/session-panel-fixtures";
import { createAgentSessionFixture } from "@/test-utils/shared-test-fixtures";
import { useSessionChildTabs } from "./session-child-tabs";
import { sessionPanelLayoutStorageKey } from "./session-panel-layout-store";
import { useSessionPanels } from "./use-session-panels";

const parent = {
  kind: "workspace_session",
  workspaceId: "workspace",
  sessionId: "parent",
} as const;
const owner = { ...parent, kind: "chat" } as const;
const child: SideChatStartResult = {
  sideChat: {
    kind: "workspace_session",
    parent,
    id: "child",
    used: false,
    readOnly: false,
    record: workspaceSessionRecord("child", { generatedTitle: "Side chat" }),
  },
  delivery: null,
};

async function renderStart() {
  const request = Promise.withResolvers<SideChatStartResult>();
  const discard = mock(async () => undefined);
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      hasCapability: () => true,
      client: {
        sideChatStart: () => request.promise,
        sideChatDiscardUnused: discard,
      },
    }),
  });
  connection.queryClient.setQueryData(sideChatInventoryOptions(parent).queryKey, []);
  const sessions = createAgentSessionsStore(parent.workspaceId);
  const session = createAgentSessionFixture({ messages: [buildMessage("user", "Parent")] });
  sessions.replaceSession(session);
  const terminals = createTerminalSessionsFixture();
  const operations = createAgentOperationsFixture();
  const runtime = createHostRuntimeStatusContextValue();
  const view = renderHook(
    () => {
      const children = useSessionChildTabs(parent, session, false);
      const panels = useSessionPanels({ owner, selectionKey: "chat", terminals, children });
      return { right: panels.right, sideChats: children.sideChats };
    },
    {
      wrapper: ({ children }) => (
        <QueryProvider connection={connection}>
          <AgentOperationsContext value={operations}>
            <HostRuntimeStatusContext value={runtime}>
              <AgentSessionsContext value={sessions}>{children}</AgentSessionsContext>
            </HostRuntimeStatusContext>
          </AgentOperationsContext>
        </QueryProvider>
      ),
    },
  );
  await act(async () => {});
  const current = () => view.result.current;
  act(() => current().right.onAddTab());
  let start!: Promise<void>;
  act(() => {
    start = current().sideChats.start();
  });
  const pending = current().right.tabs.find((tab) => tab.kind === "side_chat");
  expect(pending).toMatchObject({ sideChatId: null });
  expect(current().right.selectedTabId).toBe(pending!.id);
  expect(current().right.tabs.some((tab) => tab.kind === "new_tab")).toBe(false);
  const saved = () => connection.layoutStorage.getItem(sessionPanelLayoutStorageKey(owner));
  expect(saved()).not.toContain(pending!.id);
  return { current, saved, request, start, discard, unmount: view.unmount };
}

test("a side chat opens immediately and finishes in place without stealing another tab's selection", async () => {
  const { current, saved, request, start, unmount } = await renderStart();
  try {
    act(() => current().right.onSelect("files"));
    await act(async () => {
      request.resolve(child);
      await start;
    });
    await waitFor(() => expect(current().right.tabs.at(-1)).toMatchObject({ sideChatId: "child" }));
    expect(current().right.selectedTabId).toBe("files");
    expect(JSON.parse(saved()!).panels.right).toContainEqual({ kind: "side_chat", id: "child" });
  } finally {
    unmount();
  }
});

test("closing the starting tab discards its unused session when creation finishes", async () => {
  const { current, request, start, discard, unmount } = await renderStart();
  try {
    act(() => current().right.onClose(current().right.selectedTabId!));
    await act(async () => {
      request.resolve(child);
      await start;
    });
    expect(discard).toHaveBeenCalledWith({ workspaceId: parent.workspaceId, id: "child" });
    expect(current().right.tabs.some((tab) => tab.kind === "side_chat")).toBe(false);
  } finally {
    unmount();
  }
});

test("a failed start removes only its pending tab and releases the start guard", async () => {
  const { current, request, start, unmount } = await renderStart();
  try {
    await act(async () => {
      request.reject(new Error("Cannot fork this session"));
      await expect(start).rejects.toThrow("Cannot fork this session");
    });
    expect(current().right.tabs.map((tab) => tab.kind)).toEqual(["diffs", "files"]);
    expect(current().sideChats.blockedReason).toBeNull();
  } finally {
    unmount();
  }
});
