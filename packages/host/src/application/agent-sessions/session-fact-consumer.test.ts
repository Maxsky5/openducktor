import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AgentSessionLiveRef, TaskAgentSessions } from "@openducktor/contracts";
import type { SessionFact } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { createSqliteAgentSessionTurnStore } from "../../adapters/sqlite/sqlite-agent-session-turn-store";
import { createSqliteSessionFactCommit } from "../../adapters/sqlite/sqlite-session-fact-commit";
import { createSqliteTaskRepository } from "../../adapters/sqlite/sqlite-task-repository";
import { createSqliteHostDatabaseManager } from "../../adapters/sqlite/sqlite-task-repository-context";
import {
  createSqliteTaskStoreHarness,
  openHostDatabaseTestConnection,
  type SqliteTaskStoreTestHarness,
} from "../../adapters/sqlite/sqlite-task-store-test-support";
import { HostOperationError } from "../../effect/host-errors";
import { createAgentSessionRecord } from "../../ports/task-store-port-contract.test-support";
import type { TaskStorePort } from "../../ports/task-repository-ports";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { workspaceSessionOwnership } from "../../test-support/workspace-session-ownership";
import { BUILTIN_TASK_ASSIGNMENT } from "../tasks/task-workflows";
import { createSessionFactConsumer } from "./session-fact-consumer";
import { createHarness } from "./test-support/agent-message-delivery-harness";

let database: SqliteTaskStoreTestHarness;
beforeEach(async () => {
  database = await createSqliteTaskStoreHarness();
});
afterEach(async () => {
  await database.cleanup();
});

/** A task with one saved session of `runtimeKind`, and the live ref of that session. */
const savedSession = async (runtimeKind: "claude" | "codex" = "claude") => {
  const task = await Effect.runPromise(
    database.store.createTask({
      workspaceId: database.workspaceId,
      status: "open",
      workflow: BUILTIN_TASK_ASSIGNMENT,
      task: { title: "Facts", issueType: "task", priority: 2 },
    }),
  );
  const session = createAgentSessionRecord({
    runnerId: TEST_RUNNER_ID,
    runtimeKind,
    startedAt: new Date(1_000).toISOString(),
    lastActivityAt: 2_000,
  });
  await Effect.runPromise(
    database.store.upsertAgentSession({
      workspaceId: database.workspaceId,
      ownershipScope: workspaceSessionOwnership({ workspaceId: database.workspaceId }),
      taskId: task.id,
      session,
    }),
  );
  const ref: AgentSessionLiveRef = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: database.workspaceId,
    runtimeKind: session.runtimeKind,
    workingDirectory: session.workingDirectory,
    externalSessionId: session.externalSessionId,
  };
  const saved = async (store: TaskStorePort = database.store) =>
    (
      await Effect.runPromise(
        store.listAgentSessionsForTasks({ workspaceId: database.workspaceId, taskIds: [task.id] }),
      )
    )[0]!.agentSessions[0]!;
  return { ref, saved };
};

const setup = ({
  store = database.store,
  withHostDatabase = database.withHostDatabase,
  workspaceOpen = true,
}: {
  store?: TaskStorePort;
  withHostDatabase?: SqliteTaskStoreTestHarness["withHostDatabase"];
  workspaceOpen?: boolean;
} = {}) => {
  const calls: string[] = [];
  const records: Array<{ workspaceId: string; records: TaskAgentSessions }> = [];
  const faults: Array<{ ref: AgentSessionLiveRef; message: string }> = [];
  const logs: string[] = [];
  const turns = createSqliteAgentSessionTurnStore({ withHostDatabase });
  const consumer = createSessionFactConsumer({
    workspace: {
      recordActivity: (ref, at) =>
        Effect.sync(() => {
          calls.push(`activity ${ref.externalSessionId} ${at}`);
        }),
      recordObservedMessage: (ref, accepted) =>
        Effect.sync(() => {
          calls.push(`message ${ref.externalSessionId} ${accepted.text} ${accepted.occurredAt}`);
        }),
      syncTitleAfterTurn: (ref) =>
        Effect.sync(() => {
          calls.push(`title ${ref.externalSessionId}`);
        }),
    },
    readOpenWorkspace: () =>
      Effect.succeed(workspaceOpen ? { workspaceId: database.workspaceId } : null),
    tasks: store,
    turns,
    publishActivityRecords: (scope, saved) =>
      Effect.sync(() => {
        records.push({ workspaceId: scope.workspaceId, records: saved });
      }),
    reportPersistenceFault: (ref, message) =>
      Effect.sync(() => {
        faults.push({ ref, message });
      }),
    log: (message) =>
      Effect.sync(() => {
        logs.push(message);
      }),
  });
  const apply = (...facts: SessionFact[]) =>
    Effect.runPromise(Effect.forEach(facts, consumer.apply, { discard: true }));
  return { apply, calls, records, faults, logs, turns, consumer };
};

const accepted = (ref: AgentSessionLiveRef, startedAtMs: number): SessionFact => ({
  kind: "user_message_accepted",
  ref,
  userMessageId: "user-1",
  userMessageHash: "hash",
  startedAtMs,
  model: null,
  titleText: "Fix the build",
});

const ended = (ref: AgentSessionLiveRef, completedAtMs: number): SessionFact => ({
  kind: "turn_ended",
  ref,
  completedAtMs,
  outcome: "completed",
  turn: {
    userMessageId: "user-1",
    durationMs: 1_000,
    finalMessageId: "answer",
    interruption: null,
  },
});

test("saves the latest activity and publishes the task records through the runner", async () => {
  const { ref, saved } = await savedSession();
  const h = setup();

  await h.apply(
    { kind: "session_activity", rootRef: ref, atMs: 5_000 },
    { kind: "session_activity", rootRef: ref, atMs: 4_000 },
  );

  expect((await saved()).lastActivityAt).toBe(5_000);
  // An older activity changes no record, so the runner publishes only the first one.
  expect(h.records).toHaveLength(1);
  expect(h.records[0]).toMatchObject({
    workspaceId: database.workspaceId,
    records: { agentSessions: [{ lastActivityAt: 5_000 }] },
  });
});

test("publishes activity only after the journal commits the retry", async () => {
  const { ref, saved } = await savedSession();
  const { consumer, records, faults } = setup();
  const { registry } = createTestRunnerRegistry([ref]);
  const connection = await Effect.runPromise(registry.resolve(ref));
  const journal = createSqliteSessionFactCommit(database.withHostDatabase);
  const diskFull = Effect.fail(
    new HostOperationError({ operation: "test", message: "Disk full." }),
  );
  let failWrite = true;
  const apply = consumer.forRunner({
    connection,
    authorize: (session) => registry.check(connection, session.workspaceId),
    delivery: createHarness().service,
    sideChats: undefined,
    peers: { notify: () => Effect.void },
    journal: {
      commit: (runnerId, cursor, write) =>
        journal.commit(runnerId, cursor, failWrite ? write.pipe(Effect.andThen(diskFull)) : write),
    },
  });
  const fact = { kind: "session_activity", rootRef: ref, atMs: 5_000 } as const;
  await expect(Effect.runPromise(apply(fact, 1))).rejects.toThrow("Disk full.");
  expect((await saved()).lastActivityAt).toBe(2_000);
  expect(await Effect.runPromise(journal.applied(ref.runnerId))).toBe(0);
  expect(records).toHaveLength(0);
  expect(faults).toEqual([{ ref, message: "Disk full." }]);

  failWrite = false;
  await Effect.runPromise(apply(fact, 1));
  expect(await Effect.runPromise(journal.applied(ref.runnerId))).toBe(1);
  expect((await saved()).lastActivityAt).toBe(5_000);
  expect(records).toMatchObject([
    { workspaceId: ref.workspaceId, records: { agentSessions: [{ lastActivityAt: 5_000 }] } },
  ]);
});

test("saves the turn of an accepted message only in an open workspace, and its end", async () => {
  const { ref } = await savedSession("codex");
  const closed = setup({ workspaceOpen: false });
  await closed.apply(accepted(ref, 3_000), ended(ref, 4_000));
  expect(await Effect.runPromise(closed.turns.listTurns(ref))).toEqual([]);
  // The chat title does not need an open workspace.
  expect(closed.calls).toEqual([
    `message ${ref.externalSessionId} Fix the build 3000`,
    `title ${ref.externalSessionId}`,
  ]);

  const open = setup();
  await open.apply(accepted(ref, 3_000), ended(ref, 4_000));
  expect(await Effect.runPromise(open.turns.listTurns(ref))).toMatchObject([
    {
      userMessageId: "user-1",
      startedAt: new Date(3_000).toISOString(),
      end: { completedAt: new Date(4_000).toISOString(), outcome: "completed", durationMs: 1_000 },
    },
  ]);
});

test("syncs the title after a turn only for a runtime that takes it after the turn", async () => {
  const { ref } = await savedSession("codex");
  const h = setup();
  // OpenCode takes the title at once, when the server saves the accepted message.
  const opencode = { ...ref, runtimeKind: "opencode" as const, externalSessionId: "opencode-1" };
  // A turn end without a run of the runner also syncs the title.
  const turnWithoutRun: SessionFact = {
    kind: "turn_ended",
    ref,
    completedAtMs: 4_000,
    outcome: "completed",
    turn: null,
  };

  await h.apply(ended(opencode, 4_000), turnWithoutRun);

  expect(h.calls).toEqual([`title ${ref.externalSessionId}`]);
});

test("a failed save logs and reports a session fault before a retry", async () => {
  const { ref, saved } = await savedSession();
  const h = setup({
    store: {
      ...database.store,
      recordAgentSessionActivity: (input) =>
        input.occurredAt === 3_000
          ? Effect.fail(new HostOperationError({ operation: "test", message: "Disk full." }))
          : database.store.recordAgentSessionActivity(input),
    },
  });

  await expect(h.apply({ kind: "session_activity", rootRef: ref, atMs: 3000 })).rejects.toThrow(
    "Disk full.",
  );
  await h.apply({ kind: "session_activity", rootRef: ref, atMs: 6000 });

  expect(h.faults).toEqual([{ ref, message: "Disk full." }]);
  expect(h.logs).toEqual([`agent-session.persist ${ref.externalSessionId}: Disk full.`]);
  expect((await saved()).lastActivityAt).toBe(6_000);
});

test("two servers over one database save one turn row and the latest activity", async () => {
  const { ref, saved } = await savedSession("codex");
  const secondHost = createSqliteHostDatabaseManager({
    configDir: database.configDir,
    taskWorkflows: builtinTaskWorkflows,
    openConnection: openHostDatabaseTestConnection,
  });
  try {
    const secondStore = createSqliteTaskRepository({ contextProvider: secondHost.withDatabase });
    const first = setup();
    const second = setup({ store: secondStore, withHostDatabase: secondHost.withHostDatabase });
    const facts: SessionFact[] = [
      accepted(ref, 3_000),
      { kind: "session_activity", rootRef: ref, atMs: 3_000 },
      ended(ref, 4_000),
      { kind: "session_activity", rootRef: ref, atMs: 4_000 },
    ];

    // Both processes observe the same native session, in different interleavings.
    await first.apply(...facts.slice(0, 2));
    await second.apply(...facts);
    await first.apply(...facts.slice(2));

    expect(await Effect.runPromise(first.turns.listTurns(ref))).toHaveLength(1);
    expect(await Effect.runPromise(second.turns.listTurns(ref))).toMatchObject([
      { userMessageId: "user-1", end: { outcome: "completed" } },
    ]);
    expect((await saved()).lastActivityAt).toBe(4_000);
    expect((await saved(secondStore)).lastActivityAt).toBe(4_000);
  } finally {
    await Effect.runPromise(secondHost.dispose());
  }
});
