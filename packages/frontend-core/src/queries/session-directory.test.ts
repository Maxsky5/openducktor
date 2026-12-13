import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import {
  formatSessionId,
  REMOTE_SESSION_DIRECTORY_CONTEXT_CAPABILITY,
  REMOTE_SIDE_CHATS_CAPABILITY,
  type SessionAddress,
  type SessionDirectoryEntry,
  type SessionDirectoryListInput,
  type SessionDirectorySearchContext,
} from "@openducktor/contracts";
import {
  sessionDirectoryConnectionFixture,
  sessionEntryFixture,
} from "../test-support/session-directory-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import {
  invalidateTaskSessionDirectoryEntries,
  invalidateWorkspaceSessionDirectoryEntry,
  lookupOfEntryRead,
  resolveSessionEntry,
  sessionDirectorySearchQueryOptions,
  invalidateSideChatDirectory,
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
  test("opts in for both batched chips and picker searches only on capable hosts", async () => {
    for (const enabled of [false, true]) {
      const values: (boolean | undefined)[] = [];
      const host = createTestHostConnection({
        hasCapability: () => enabled,
        client: {
          sessionDirectoryList: async (input) => {
            values.push(input.includeSideChats);
            return { entries: [], total: 0, nextCursor: null };
          },
        },
      });
      const { queryClient } = createTestClientConnection({ host });
      await resolveSessionEntry(queryClient, chat);
      await queryClient.fetchQuery(sessionDirectorySearchQueryOptions(queryClient, "ws-1", "plan"));
      expect(values).toEqual(enabled ? [true, true] : [undefined, undefined]);
    }
  });

  test("gates context and search limit on session.directory_context.v1 capability", async () => {
    const context: SessionDirectorySearchContext = {
      kind: "task",
      taskId: "odt-42",
      externalSessionId: "ses-9",
    };
    for (const supported of [false, true]) {
      const received: SessionDirectoryListInput[] = [];
      const host = createTestHostConnection({
        hasCapability: (capability) =>
          capability === REMOTE_SIDE_CHATS_CAPABILITY ||
          (capability === REMOTE_SESSION_DIRECTORY_CONTEXT_CAPABILITY && supported),
        client: {
          sessionDirectoryList: async (input) => {
            received.push(input);
            return { entries: [], total: 0, nextCursor: null };
          },
        },
      });
      const { queryClient } = createTestClientConnection({ host });
      await queryClient.fetchQuery(
        sessionDirectorySearchQueryOptions(queryClient, "ws-1", "plan", context),
      );
      const expected: SessionDirectoryListInput = {
        workspaceId: "ws-1",
        query: "plan",
        includeSideChats: true,
        allWorkspaces: true,
        order: "relevance",
        limit: supported ? 5 : 6,
      };
      if (supported) {
        expected.context = context;
      }
      expect(received).toEqual([expected]);
    }
  });

  test("keys autocomplete searches without context collisions while preserving search invalidation", async () => {
    const first = sessionDirectoryQueryKeys.search("ws-1", "fix", {
      kind: "task",
      taskId: "a:b",
    });
    const second = sessionDirectoryQueryKeys.search("ws-1", "fix", {
      kind: "task",
      taskId: "a",
      externalSessionId: "b",
    });
    const workspaceKey = sessionDirectoryQueryKeys.search("ws-1", "fix", {
      kind: "workspace",
      workspaceSessionId: "a:b",
    });

    const { queryClient } = createTestClientConnection();
    const firstEntries = [sessionEntryFixture(task, "First")];
    const secondEntries = [sessionEntryFixture(task, "Second")];
    const workspaceEntries = [sessionEntryFixture(chat, "Workspace")];
    queryClient.setQueryData(first, firstEntries);
    queryClient.setQueryData(second, secondEntries);
    queryClient.setQueryData(workspaceKey, workspaceEntries);
    expect(queryClient.getQueryData(first)).toBe(firstEntries);
    expect(queryClient.getQueryData(second)).toBe(secondEntries);
    expect(queryClient.getQueryData(workspaceKey)).toBe(workspaceEntries);

    await invalidateTaskSessionDirectoryEntries(queryClient, "ws-1", ["a:b"]);
    expect(queryClient.getQueryState(first)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(second)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(workspaceKey)?.isInvalidated).toBe(true);
  });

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

  test("invalidates old child addresses and picker results from another workspace", async () => {
    const { queryClient, stale } = seed();
    const search = sessionDirectoryQueryKeys.search("other", "idea");
    queryClient.setQueryData(search, []);
    const member = {
      runtimeKind: "codex" as const,
      externalSessionId: "ses-9",
      workingDirectory: "/repo",
    };
    await invalidateSideChatDirectory(
      queryClient,
      "ws-1",
      {
        kind: "task_session",
        id: "child",
        used: true,
        title: "Idea",
        readOnly: false,
        parent: {
          kind: "task_session",
          workspaceId: "ws-1",
          taskId: "odt-42",
          role: "build",
          first: { ...member, externalSessionId: "parent" },
        },
        records: [
          {
            ...member,
            runnerId: TEST_RUNNER_ID,
            role: "build",
            selectedModel: null,
            startedAt: "2026-12-01T00:00:00Z",
          },
        ],
      },
      null,
      "child",
    );
    expect(stale()).toEqual([false, true, false, true]);
    expect(queryClient.getQueryState(search)?.isInvalidated).toBe(true);
  });

  test("invalidates a removed child chip without an inventory read", async () => {
    const { queryClient, stale } = seed();
    queryClient.setQueryData<SessionDirectoryEntry>(
      sessionEntryQueryOptions(queryClient, task).queryKey,
      {
        ...sessionEntryFixture(task, "Idea"),
        sideChat: {
          id: "child",
          parent: { ...task, externalSessionId: "parent" },
          parentTitle: "Fix login",
        },
      },
    );
    await invalidateSideChatDirectory(queryClient, "ws-1", undefined, null, "child");
    expect(stale()).toEqual([false, true, false, true]);
  });

  test("marks the entries of the changed tasks and the searches stale after a task event", async () => {
    const { queryClient, stale } = seed();
    await invalidateTaskSessionDirectoryEntries(queryClient, "ws-1", ["odt-42"]);
    // Chat, task odt-42, task odt-7, search.
    expect(stale()).toEqual([false, true, false, true]);
  });

  test("marks a chat entry stale only when a field that its card shows or its runtime binding changes", async () => {
    const record: Parameters<typeof invalidateWorkspaceSessionDirectoryEntry>[3] = {
      id: "c-1",
      externalSessionId: "ext-1",
      manualTitle: null,
      generatedTitle: "Plan",
      archivedAt: null,
      runtimeKind: "codex",
      selectedModel: null,
    };
    const activity = seed();
    await invalidateWorkspaceSessionDirectoryEntry(activity.queryClient, "ws-1", record, record);
    expect(activity.stale()).toEqual([false, false, false, false]);
    const bound = seed();
    await invalidateWorkspaceSessionDirectoryEntry(
      bound.queryClient,
      "ws-1",
      { ...record, externalSessionId: null },
      record,
    );
    expect(bound.stale()).toEqual([true, false, false, true]);
    const handedOff = seed();
    await invalidateWorkspaceSessionDirectoryEntry(handedOff.queryClient, "ws-1", record, {
      ...record,
      externalSessionId: "ext-2",
    });
    expect(handedOff.stale()).toEqual([true, false, false, true]);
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
