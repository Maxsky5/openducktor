import "../test-support/dom-environment";
import { expect, test } from "bun:test";
import type { SessionDirectoryEntry } from "@openducktor/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import {
  sessionDirectoryConnectionFixture,
  sessionEntryFixture,
} from "../test-support/session-directory-fixtures";
import {
  useOpenSessionAddress,
  useOpenSessionEntryTarget,
  type SessionOpenFailure,
} from "./session-chip";

const address = { kind: "workspace", workspaceId: "ws", workspaceSessionId: "parent" } as const;
const parent = sessionEntryFixture(address, "Plan");
const child = {
  ...sessionEntryFixture({ ...address, workspaceSessionId: "child" }, "Question"),
  sideChat: { id: "side", parent: address, parentTitle: parent.displayName },
};

test.each([
  { entries: [parent], failure: null, direct: [parent], linked: [parent, "side"] },
  {
    entries: [],
    failure: null,
    direct: {
      tone: "warning",
      title: "Session not available",
      description: "The session no longer exists in this workspace.",
    },
    linked: {
      tone: "warning",
      title: "Session not available",
      description: "The parent session is no longer available.",
    },
  },
  {
    entries: [],
    failure: "Host offline",
    direct: { tone: "error", title: "The session did not open.", description: "Host offline" },
    linked: { tone: "error", title: "The side chat did not open.", description: "Host offline" },
  },
])(
  "opens a session and its side chat or reports the reason %#",
  async ({ entries, failure, direct, linked }) => {
    const { queryClient } = sessionDirectoryConnectionFixture(entries, failure);
    type Outcome =
      | SessionOpenFailure
      | readonly [SessionDirectoryEntry, sideChatId?: string | undefined];
    const session = Promise.withResolvers<Outcome>();
    const sideChat = Promise.withResolvers<Outcome>();
    const { result, unmount } = renderHook(
      () => ({
        open: useOpenSessionAddress((entry) => session.resolve([entry]), session.resolve),
        openChild: useOpenSessionEntryTarget((...args) => sideChat.resolve(args), sideChat.resolve),
      }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        ),
      },
    );
    result.current.open(address);
    result.current.openChild(child);
    expect(await session.promise).toEqual(direct);
    expect(await sideChat.promise).toEqual(linked);
    unmount();
  },
);
