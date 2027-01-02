import { Database } from "bun:sqlite";
import { expect, onTestFinished, test } from "bun:test";
import type { AgentChatRef, WorkspaceSession } from "@openducktor/contracts";
import { Effect } from "effect";
import { createAgentSessionRecord } from "../../ports/task-store-port-contract-fixtures";
import { routineSettings } from "../../application/routines/test-support/routine-harness";
import { createSqliteRoutineStore } from "./sqlite-routine-store";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createSqliteAgentSessionTurnStore } from "./sqlite-agent-session-turn-store";
import { createSqliteRunnerRegistrations } from "./sqlite-runner-registrations";
import { createSqliteRuntimeHandoffStore } from "./sqlite-runtime-handoffs";
import { createSqliteSessionFactCommit } from "./sqlite-session-fact-commit";
import { createSqliteSessionSnoozeStore } from "./sqlite-session-snooze-store";
import { createSqliteSideChatStore } from "./sqlite-side-chat-store";
import { createSqliteTaskStoreHarness, insertRawTask } from "./sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "./sqlite-workspace-session-store";

const run = Effect.runPromise;
const serverUrl = "https://host.example/work";
const claude = { runtimeKind: "claude", providerId: "claude", modelId: "opus" } as const;

const setup = async () => {
  const h = await createSqliteTaskStoreHarness();
  onTestFinished(h.cleanup);
  // The first read creates the database file.
  await run(h.store.diagnoseRepoStore(h.scope));
  const registrations = createSqliteRunnerRegistrations(h.withHostDatabase);
  const stores = {
    chats: createSqliteWorkspaceSessionStore(h),
    side: createSqliteSideChatStore(h.contextProvider),
    handoffs: createSqliteRuntimeHandoffStore(h.contextProvider),
    snoozes: createSqliteSessionSnoozeStore(h),
    turns: createSqliteAgentSessionTurnStore(h),
    journal: createSqliteSessionFactCommit(h.withHostDatabase),
  };
  const { scope } = h;
  const ownershipScope = { catalogRevision: 0, workspaces: [scope] };
  const inDatabase = <A>(use: (database: Database) => A) => {
    const database = new Database(h.databasePath);
    try {
      database.run("PRAGMA foreign_keys = ON");
      return use(database);
    } finally {
      database.close();
    }
  };
  const sql = (statement: string, ...values: (string | number | null)[]) =>
    inDatabase((database) => database.query(statement).run(...values));
  const dump = () =>
    inDatabase((database) =>
      Object.fromEntries(
        database
          .query<{ name: string }, []>("select name from sqlite_master where type = 'table'")
          .all()
          .map(({ name }) => [name, database.query(`select * from "${name}"`).all()]),
      ),
    );

  const register = async (displayName: string, journalCursor?: number) => {
    const runnerId = crypto.randomUUID();
    const { token } = await run(registrations.issueToken(serverUrl));
    const input = {
      runnerId,
      serverId: crypto.randomUUID(),
      displayName,
      platform: "linux",
      appVersion: "1.0",
      ...(journalCursor !== undefined && { journalCursor }),
    };
    await run(registrations.redeem(token, input));
    return input;
  };

  const chat = (runnerId: string, id: string): WorkspaceSession => ({
    id,
    runnerId,
    runtimeKind: "codex",
    externalSessionId: `${id}-native`,
    roleSnapshot: null,
    executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
    selectedModel: null,
    targetBranch: null,
    manualTitle: id,
    generatedTitle: null,
    archivedAt: null,
    createdAt: 1,
    updatedAt: 2,
  });
  const chatRef = (sessionId: string) =>
    ({ ...scope, kind: "workspace_session", sessionId }) as const;
  const createChat = (runnerId: string, id: string) =>
    run(stores.chats.create({ ...scope, ownershipScope, session: chat(runnerId, id) }));

  /** Every kind of record that names a runner. The prefix marks each record of this runner. */
  const work = async (runnerId: string, prefix: string) => {
    const taskId = `${prefix}-task`;
    const first = {
      ...createAgentSessionRecord({ externalSessionId: `${prefix}-root`, role: "build" }),
      runnerId,
    };
    insertRawTask({
      databasePath: h.databasePath,
      taskId,
      status: "in_progress",
      agentSessionsJson: JSON.stringify([first]),
    });
    insertRawTask({ databasePath: h.databasePath, taskId: `${prefix}-pending` });
    sql("update tasks set runner_id = ? where id = ?", runnerId, taskId);
    sql("update tasks set pending_runner_id = ? where id = ?", runnerId, `${prefix}-pending`);
    sql("insert or ignore into workspace_runners values (?, ?)", scope.workspaceId, runnerId);
    const identity = {
      runtimeKind: first.runtimeKind,
      workingDirectory: first.workingDirectory,
      externalSessionId: first.externalSessionId,
    };
    const root: AgentChatRef = {
      ...scope,
      kind: "task_session",
      taskId,
      role: "build",
      first: identity,
    };
    await run(
      stores.handoffs.commit({
        chat: root,
        model: claude,
        acceptedAt: 5,
        contextPrefix: null,
        link: {
          runnerId,
          from: identity,
          to: { ...identity, runtimeKind: "claude", externalSessionId: `${prefix}-next` },
          partialHistory: false,
          firstMessageId: `${prefix}-handoff`,
        },
      }),
    );
    const sideSession = { ...first, externalSessionId: `${prefix}-side-native` };
    await run(
      stores.side.create({
        id: `${prefix}-task-side`,
        ownershipScope,
        parent: root,
        child: { ...root, first: { ...identity, externalSessionId: `${prefix}-side-native` } },
        session: sideSession,
      }),
    );
    await createChat(runnerId, `${prefix}-chat`);
    await run(
      stores.side.create({
        id: `${prefix}-chat-side`,
        ownershipScope,
        parent: chatRef(`${prefix}-chat`),
        child: chatRef(`${prefix}-chat-child`),
        session: chat(runnerId, `${prefix}-chat-child`),
      }),
    );
    for (const snoozed of [root, chatRef(`${prefix}-chat`)])
      await run(stores.snoozes.set({ chat: snoozed, snoozedAt: 1, wakeAt: null }));
    await run(
      stores.turns.recordTurnStart({
        runnerId,
        runtimeKind: "codex",
        externalSessionId: `${prefix}-chat-native`,
        workspaceId: scope.workspaceId,
        userMessageId: `${prefix}-message`,
        userMessageHash: "a".repeat(64),
        startedAt: "2026-06-10T10:00:00.000Z",
      }),
    );
    sql(
      `insert into session_message_queues (runner_id, workspace_id, runtime_kind, working_directory,
        external_session_id, owner_kind, workspace_session_id, updated_at_ms)
        values (?, ?, 'codex', '/repo', ?, 'repository', ?, 1)`,
      runnerId,
      scope.workspaceId,
      `${prefix}-chat-native`,
      `${prefix}-chat`,
    );
    sql(
      `insert into session_message_queue_entries (submission_id, runner_id, workspace_id, runtime_kind,
        working_directory, external_session_id, position, queued_at, state, parts_json)
        values (?, ?, ?, 'codex', '/repo', ?, 0, '2026-06-10T10:00:00.000Z', 'queued', '[]')`,
      `${prefix}-submission`,
      runnerId,
      scope.workspaceId,
      `${prefix}-chat-native`,
    );
    await run(stores.journal.commit(runnerId, 1, Effect.void));
    return { root, taskId };
  };
  const violations = () =>
    inDatabase((database) => database.query("PRAGMA foreign_key_check").all());
  return { ...h, ...stores, registrations, register, work, createChat, sql, dump, violations };
};

test("forgets one revoked runner in all its records and keeps the work of the others", async () => {
  const h = await setup();
  const lost = await h.register("Lost");
  const kept = await h.register("Kept");
  await h.work(TEST_RUNNER_ID, "own");
  await h.work(kept.runnerId, "kept");
  await h.work(lost.runnerId, "lost");
  const { registrations } = h;

  for (const refused of [TEST_RUNNER_ID, lost.runnerId]) {
    await expect(run(registrations.previewForget(refused))).rejects.toThrow("revoked remote");
    await expect(run(registrations.forget(refused))).rejects.toThrow("revoked remote");
  }
  await run(registrations.revoke(lost.runnerId));
  await run(registrations.issueToken(serverUrl, lost.runnerId));

  // The root, its side chat, the chat and its side chat. The handoff continues the root.
  expect(await run(registrations.previewForget(lost.runnerId))).toEqual({
    workspaces: 1,
    tasks: 2,
    sessions: 4,
  });
  const before = h.dump();
  await run(registrations.forget(lost.runnerId));
  const after = h.dump();

  expect(h.violations()).toEqual([]);
  expect(JSON.stringify(after)).not.toContain(lost.runnerId);
  const { tasks: tasksBefore, host_metadata: _metadataBefore, ...recordsBefore } = before;
  const { tasks: tasksAfter, host_metadata: _metadataAfter, ...recordsAfter } = after;
  for (const [table, rows] of Object.entries(recordsBefore))
    expect({ table, rows: recordsAfter[table] }).toEqual({
      table,
      rows: rows.filter(
        (row) => !/lost-/.test(JSON.stringify(row)) && !JSON.stringify(row).includes(lost.runnerId),
      ),
    });
  expect(tasksAfter).toEqual(
    JSON.parse(JSON.stringify(tasksBefore).replaceAll(`"${lost.runnerId}"`, "null")),
  );
  await expect(run(registrations.forget(lost.runnerId))).rejects.toThrow("not registered");
});

test("keeps the records of another runner when a side chat or handoff mixes both", async () => {
  const h = await setup();
  const lost = await h.register("Lost");
  const kept = await h.register("Kept");
  await h.work(lost.runnerId, "lost");
  await h.createChat(kept.runnerId, "kept-parent");
  await h.createChat(kept.runnerId, "kept-child");
  const { workspaceId } = h.scope;
  const key = (sessionId: string) =>
    JSON.stringify({ workspaceId, kind: "workspace_session", sessionId });
  h.sql(
    "insert into side_chats (workspace_id, id, parent_key, child_key, workspace_session_id) values (?, 'mixed', ?, ?, 'kept-child')",
    workspaceId,
    key("lost-chat"),
    key("kept-child"),
  );
  const link = (runnerId: string, target: string, ordinal: number) =>
    h.sql(
      `insert into runtime_handoffs (workspace_id, workspace_session_id, runner_id, working_directory,
        ordinal, source_runtime, source_runtime_profile_id, source_session_id, target_runtime,
        target_runtime_profile_id, target_session_id, first_message_id, partial_history)
        values (?, 'kept-parent', ?, '/repo', ?, 'claude', 'claude', 's', 'codex', 'codex', ?, 'm', 0)`,
      workspaceId,
      runnerId,
      ordinal,
      target,
    );
  link(lost.runnerId, "from-lost", 0);
  link(kept.runnerId, "from-kept", 1);
  await run(h.registrations.revoke(lost.runnerId));

  await run(h.registrations.forget(lost.runnerId));

  expect(h.violations()).toEqual([]);
  const after = h.dump();
  expect(after.workspace_sessions).toHaveLength(2);
  expect(after.side_chats).toMatchObject([{ id: "mixed", workspace_session_id: "kept-child" }]);
  expect(after.runtime_handoffs).toMatchObject([{ target_session_id: "from-kept" }]);
});

test("a failed removal leaves every record as it was", async () => {
  const h = await setup();
  const lost = await h.register("Lost");
  await h.work(lost.runnerId, "lost");
  await run(h.registrations.revoke(lost.runnerId));
  h.sql(
    "create trigger refuse_removal before delete on runners begin select raise(abort, 'disk full'); end",
  );
  const before = h.dump();
  await expect(run(h.registrations.forget(lost.runnerId))).rejects.toThrow();
  expect(h.dump()).toEqual(before);
});

test("a forgotten machine registers as new after its last fact, and a recovery keeps its cursor", async () => {
  const h = await setup();
  const { registrations, journal } = h;
  const machine = await h.register("Laptop", 7);
  const { runnerId } = machine;
  expect(await run(journal.applied(runnerId))).toBe(7);
  await run(journal.commit(runnerId, 8, Effect.void));
  await run(registrations.revoke(runnerId));

  const recovery = await run(registrations.issueToken(serverUrl, runnerId));
  await run(registrations.redeem(recovery.token, { ...machine, journalCursor: 12 }));
  expect(await run(journal.applied(runnerId))).toBe(8);

  await run(registrations.revoke(runnerId));
  await run(registrations.forget(runnerId));
  const general = await run(registrations.issueToken(serverUrl));
  await run(registrations.redeem(general.token, { ...machine, journalCursor: 12 }));
  expect(await run(journal.applied(runnerId))).toBe(12);
  await run(journal.commit(runnerId, 13, Effect.void));
});

test("pauses the Routines of a forgotten runner and skips their waiting run", async () => {
  const h = await setup();
  const lost = await h.register("Lost");
  const routines = createSqliteRoutineStore(h.withHostDatabase);
  const hour = 60 * 60 * 1000;
  const now = Date.now();
  const due = Math.floor(now / hour) * hour;
  const create = (id: string, runnerId: string, nextRunAt: number) =>
    run(
      routines.create(
        {
          id,
          ...h.scope,
          settings: {
            ...routineSettings({ schedule: { kind: "hourly", minute: 0, timeZone: "UTC" } }),
            runnerId,
          },
          state: "active",
          nextRunAt,
        },
        now,
      ),
    );
  await create("waits", lost.runnerId, due);
  await create("later", lost.runnerId, due + hour);
  await create("other", TEST_RUNNER_ID, due + hour);
  await run(h.registrations.revoke(lost.runnerId));
  await run(h.registrations.forget(lost.runnerId));

  const states = (await run(routines.listAll())).map(({ id, state, nextRunAt, settings }) => [
    id,
    state,
    nextRunAt,
    settings.runnerId,
  ]);
  expect(states.sort()).toEqual([
    ["later", "paused", null, null],
    ["other", "active", due + hour, TEST_RUNNER_ID],
    ["waits", "paused", null, null],
  ]);
  expect(await run(routines.listRuns({ ...h.scope, routineId: "waits" }))).toMatchObject([
    { dueAt: due, result: "skipped", reason: { code: "routine_paused" } },
  ]);
  expect(await run(routines.listRuns({ ...h.scope, routineId: "later" }))).toEqual([]);
});
