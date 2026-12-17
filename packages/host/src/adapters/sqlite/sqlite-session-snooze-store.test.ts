import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { AgentChatRef, WorkspaceSession } from "@openducktor/contracts";
import { Effect } from "effect";
import { createAgentSessionRecord } from "../../ports/task-store-port-contract.test-support";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createSqliteSessionSnoozeStore } from "./sqlite-session-snooze-store";
import {
  createSqliteTaskStoreHarness,
  insertRawTask,
  type SqliteTaskStoreTestHarness,
} from "./sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "./sqlite-workspace-session-store";

const run = Effect.runPromise;
type TaskChat = Extract<AgentChatRef, { kind: "task_session" }>;
const first = createAgentSessionRecord({ externalSessionId: "build-1", role: "build" });
const chatSession: WorkspaceSession = {
  id: "chat-1",
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  externalSessionId: "chat-native",
  roleSnapshot: null,
  executionTarget: { kind: "local_repo_root", workingDirectory: "/repos/Fair Nest" },
  selectedModel: null,
  targetBranch: null,
  manualTitle: null,
  generatedTitle: "Review the cache",
  archivedAt: null,
  createdAt: 1,
  updatedAt: 2,
};

describe("saved session snoozes", () => {
  let h: SqliteTaskStoreTestHarness;
  beforeEach(async () => {
    h = await createSqliteTaskStoreHarness();
  });
  afterEach(async () => {
    await h.cleanup();
  });

  const setup = async (taskStatus = "in_progress") => {
    const chats = createSqliteWorkspaceSessionStore({
      contextProvider: h.contextProvider,
      workspacesProvider: h.workspacesProvider,
    });
    const ownershipScope = { catalogRevision: 0, workspaces: [h.scope] };
    await run(chats.create({ ...h.scope, ownershipScope, session: chatSession }));
    insertRawTask({
      databasePath: h.databasePath,
      taskId: "task-1",
      status: taskStatus,
      agentSessionsJson: JSON.stringify([first]),
    });
    const taskChat: TaskChat = {
      ...h.scope,
      kind: "task_session",
      taskId: "task-1",
      role: "build",
      first: {
        runtimeKind: first.runtimeKind,
        workingDirectory: first.workingDirectory,
        externalSessionId: first.externalSessionId,
      },
    };
    const workspaceChat: AgentChatRef = {
      ...h.scope,
      kind: "workspace_session",
      sessionId: chatSession.id,
    };
    return {
      chats,
      taskChat,
      workspaceChat,
      store: createSqliteSessionSnoozeStore({
        contextProvider: h.contextProvider,
        withHostDatabase: h.withHostDatabase,
      }),
    };
  };
  /** Runs SQL with foreign keys on, as the host connection does. */
  const execute = (statement: string) => {
    const database = new Database(h.databasePath);
    try {
      database.run("PRAGMA foreign_keys = ON");
      database.run(statement);
    } finally {
      database.close();
    }
  };

  test("saves, replaces, lists, and removes the snoozes of task and chat conversations", async () => {
    const { store, taskChat, workspaceChat } = await setup();
    await run(store.set({ chat: taskChat, snoozedAt: 1, wakeAt: 100 }));
    await run(store.set({ chat: workspaceChat, snoozedAt: 2, wakeAt: null }));
    await run(store.set({ chat: taskChat, snoozedAt: 3, wakeAt: 200 }));

    expect(await run(store.list(h.scope))).toEqual(
      expect.arrayContaining([
        { chat: taskChat, snoozedAt: 3, wakeAt: 200 },
        { chat: workspaceChat, snoozedAt: 2, wakeAt: null },
      ]),
    );
    expect(await run(store.listAll())).toHaveLength(2);
    expect(await run(store.remove(taskChat))).toEqual({
      chat: taskChat,
      snoozedAt: 3,
      wakeAt: 200,
    });
    expect(await run(store.remove(taskChat))).toBeNull();
    expect(await run(store.list(h.scope))).toEqual([
      { chat: workspaceChat, snoozedAt: 2, wakeAt: null },
    ]);
  });

  test("keys a task conversation by its first member without the runtime profile", async () => {
    const { store, taskChat } = await setup();
    await run(
      store.set({
        chat: { ...taskChat, first: { ...taskChat.first, runtimeProfileId: "codex-work" } },
        snoozedAt: 1,
        wakeAt: null,
      }),
    );

    expect(await run(store.list(h.scope))).toEqual([
      { chat: taskChat, snoozedAt: 1, wakeAt: null },
    ]);
  });

  test.each([
    [
      "an unknown chat",
      (chat: TaskChat): AgentChatRef => ({
        workspaceId: chat.workspaceId,
        kind: "workspace_session",
        sessionId: "missing",
      }),
    ],
    ["an unknown task", (chat: TaskChat): AgentChatRef => ({ ...chat, taskId: "missing" })],
    ["a session of another role", (chat: TaskChat): AgentChatRef => ({ ...chat, role: "spec" })],
    [
      "an unknown first member",
      (chat: TaskChat): AgentChatRef => ({
        ...chat,
        first: { ...chat.first, workingDirectory: "/other", externalSessionId: "x" },
      }),
    ],
  ])("refuses %s", async (_name, chatOf) => {
    const { store, taskChat } = await setup();

    await expect(
      run(store.set({ chat: chatOf(taskChat), snoozedAt: 1, wakeAt: null })),
    ).rejects.toThrow("Only a session in the session list can snooze.");
  });

  test("refuses an archived chat and a closed task", async () => {
    const { store, chats, taskChat, workspaceChat } = await setup("closed");
    await run(chats.archive({ ...h.scope, sessionId: chatSession.id, archivedAt: 5 }));

    for (const chat of [taskChat, workspaceChat])
      await expect(run(store.set({ chat, snoozedAt: 1, wakeAt: null }))).rejects.toThrow(
        "Only a session in the session list can snooze.",
      );
  });

  test("a task delete and a chat delete delete their snoozes", async () => {
    const { store, taskChat, workspaceChat } = await setup();
    await run(store.set({ chat: taskChat, snoozedAt: 1, wakeAt: null }));
    await run(store.set({ chat: workspaceChat, snoozedAt: 1, wakeAt: null }));

    execute("delete from tasks where id = 'task-1'");
    expect(await run(store.list(h.scope))).toEqual([
      { chat: workspaceChat, snoozedAt: 1, wakeAt: null },
    ]);
    execute(`delete from workspace_sessions where id = '${chatSession.id}'`);
    expect(await run(store.list(h.scope))).toEqual([]);
  });

  test("deletes only the snoozes whose wake time passed", async () => {
    const { store, taskChat, workspaceChat } = await setup();
    await run(store.set({ chat: taskChat, snoozedAt: 1, wakeAt: 100 }));
    await run(store.set({ chat: workspaceChat, snoozedAt: 1, wakeAt: null }));

    await run(store.removeDue(99));
    expect(await run(store.listAll())).toHaveLength(2);
    await run(store.removeDue(100));
    expect(await run(store.listAll())).toEqual([
      { chat: workspaceChat, snoozedAt: 1, wakeAt: null },
    ]);
  });
});
