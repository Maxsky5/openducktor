import { describe, expect, test } from "bun:test";
import { formatSessionId, type SessionAddress } from "@openducktor/contracts";
import {
  sessionDirectoryConnectionFixture,
  sessionEntryFixture,
} from "../test-support/session-directory-fixtures";
import { createTestClientConnection } from "../test-support/test-client-connection";
import {
  invalidateTaskSessionDirectoryEntries,
  invalidateWorkspaceSessionDirectoryEntry,
  lookupOfEntryRead,
  resolveSessionEntry,
  sessionDirectoryQueryKeys,
  sessionEntryQueryOptions,
} from "./session-directory";

const chat: SessionAddress = { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "c-1" };
const task: SessionAddress = {
  workspaceId: "ws-1",
  kind: "task",
  taskId: "odt-42",
  role: "build",
  externalSessionId: "ses-9",
};

describe("session entry reads", () => {
  test("reads the entries that start together in one host request", async () => {
    const { queryClient, requests } = sessionDirectoryConnectionFixture([
      sessionEntryFixture(chat, "Plan"),
      sessionEntryFixture(task, "Fix login · Builder"),
    ]);
    const [first, second] = await Promise.all([
      resolveSessionEntry(queryClient, chat),
      resolveSessionEntry(queryClient, task),
    ]);
    expect([first?.displayName, second?.displayName]).toEqual(["Plan", "Fix login · Builder"]);
    expect(requests.map(({ sessionIds }) => sessionIds)).toEqual([
      [formatSessionId(chat), formatSessionId(task)],
    ]);
  });

  test("splits a batch into requests of at most 100 sessions", async () => {
    const { queryClient, requests } = sessionDirectoryConnectionFixture([]);
    const addresses = Array.from({ length: 101 }, (_, index) => ({
      ...chat,
      workspaceSessionId: `c-${index}`,
    }));
    await Promise.all(addresses.map((address) => resolveSessionEntry(queryClient, address)));
    expect(requests.map(({ sessionIds }) => sessionIds?.length)).toEqual([100, 1]);
  });

  test("gives an earlier member of a handoff chain the entry of its active session", async () => {
    const active = sessionEntryFixture({ ...task, externalSessionId: "ses-new" }, "Fix login");
    const { queryClient } = createTestClientConnection({
      client: {
        sessionDirectoryList: async () => ({
          entries: [active],
          nextCursor: null,
          total: 1,
          matches: { [formatSessionId(task)]: active.sessionId },
        }),
      },
    });
    await expect(resolveSessionEntry(queryClient, task)).resolves.toEqual(active);
  });

  test("gives null for a session that no longer exists", async () => {
    const { queryClient } = sessionDirectoryConnectionFixture([]);
    await expect(resolveSessionEntry(queryClient, chat)).resolves.toBeNull();
  });
});

describe("session directory invalidation", () => {
  const seed = () => {
    const { queryClient } = createTestClientConnection();
    const entryKey = (address: SessionAddress) =>
      sessionEntryQueryOptions(queryClient, address).queryKey;
    const otherTask: SessionAddress = { ...task, taskId: "odt-7" };
    for (const address of [chat, task, otherTask])
      queryClient.setQueryData(entryKey(address), null);
    queryClient.setQueryData(sessionDirectoryQueryKeys.search("ws-1", "fix"), []);
    const stale = () =>
      [chat, task, otherTask]
        .map((address) => queryClient.getQueryState(entryKey(address))?.isInvalidated === true)
        .concat(
          queryClient.getQueryState(sessionDirectoryQueryKeys.search("ws-1", "fix"))
            ?.isInvalidated === true,
        );
    return { queryClient, stale };
  };

  test("marks the entries of the changed tasks and the searches stale after a task event", async () => {
    const { queryClient, stale } = seed();
    await invalidateTaskSessionDirectoryEntries(queryClient, "ws-1", ["odt-42"]);
    // Chat, task odt-42, task odt-7, search.
    expect(stale()).toEqual([false, true, false, true]);
  });

  test("marks a chat entry stale only when a field that its card shows changes", async () => {
    const record = {
      id: "c-1",
      manualTitle: null,
      generatedTitle: "Plan",
      archivedAt: null,
      runtimeKind: "codex" as const,
      selectedModel: null,
    };
    const activity = seed();
    await invalidateWorkspaceSessionDirectoryEntry(activity.queryClient, "ws-1", record, record);
    expect(activity.stale()).toEqual([false, false, false, true]);
    const renamed = seed();
    await invalidateWorkspaceSessionDirectoryEntry(renamed.queryClient, "ws-1", record, {
      ...record,
      manualTitle: "Better plan",
    });
    expect(renamed.stale()).toEqual([true, false, false, true]);
    const remodeled = seed();
    await invalidateWorkspaceSessionDirectoryEntry(remodeled.queryClient, "ws-1", record, {
      ...record,
      selectedModel: {
        runtimeKind: "codex",
        providerId: "openai",
        modelId: "gpt-6",
        variant: "high",
      },
    });
    expect(remodeled.stale()).toEqual([true, false, false, true]);
  });
});

describe("lookupOfEntryRead", () => {
  const read = { isPending: false, isError: false, error: null, data: undefined };

  test("tells loading, available, not available, and a failed read apart", () => {
    const entry = sessionEntryFixture(chat, "Plan");
    expect(lookupOfEntryRead({ ...read, isPending: true })).toEqual({ status: "loading" });
    expect(lookupOfEntryRead({ ...read, data: entry })).toEqual({ status: "available", entry });
    expect(lookupOfEntryRead({ ...read, data: null })).toEqual({ status: "unavailable" });
    expect(lookupOfEntryRead({ ...read, isError: true, error: new Error("Host down") })).toEqual({
      status: "error",
      error: "Host down",
    });
  });
});
