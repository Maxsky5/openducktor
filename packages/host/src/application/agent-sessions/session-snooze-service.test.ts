import { describe, expect, test } from "bun:test";
import {
  SESSION_SNOOZE_FUTURE_TIME_MESSAGE,
  type AgentChatRef,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type AgentSessionLiveSnapshot,
  type AgentSessionRecord,
  type ExternalTaskSyncEvent,
  type SessionSnooze,
  type SideChat,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import { createReviewTaskWorkflow } from "@openducktor/workflows/test-support";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { SessionSnoozeStorePort } from "../../ports/session-snooze-store-port";
import { createAgentSessionRecord } from "../../ports/task-store-port-contract.test-support";
import { taskCardFixture } from "../../test-support/task-card-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";
import {
  createSessionSnoozeService,
  type SnoozeEnded,
  type SnoozeFailureKind,
} from "./session-snooze-service";

const workspaceId = "fairnest";
const MINUTE = 60_000;
const review = createReviewTaskWorkflow();
// The review workflow has no Blocked state.
const workflowOf = (status: string) => (status === "blocked" ? specPlanBuildWorkflow : review);

const record = (externalSessionId: string, overrides: Partial<AgentSessionRecord> = {}) =>
  createAgentSessionRecord({
    externalSessionId,
    role: "build",
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "codex",
    workingDirectory: "/repo/worktree",
    startedAt: "2026-06-10T10:00:00.000Z",
    ...overrides,
  });
const refOf = (session: Pick<AgentSessionRecord, "externalSessionId">): AgentSessionLiveRef => ({
  runnerId: TEST_RUNNER_ID,
  workspaceId,
  runtimeKind: "codex",
  workingDirectory: "/repo/worktree",
  externalSessionId: session.externalSessionId,
});
const live = (
  externalSessionId: string,
  overrides: Partial<AgentSessionLiveSnapshot> = {},
): AgentSessionLiveSnapshot => ({
  ref: refOf({ externalSessionId }),
  activity: "idle",
  title: externalSessionId,
  startedAt: "2026-06-10T10:00:00.000Z",
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
  ...overrides,
});
const question = { pendingQuestions: [{ requestId: "q-1", questions: [] }] };
type TaskChat = Extract<AgentChatRef, { kind: "task_session" }>;
type WorkspaceChat = Extract<AgentChatRef, { kind: "workspace_session" }>;
const taskChat = (first: AgentSessionRecord, taskId = "task-1"): TaskChat => ({
  workspaceId,
  kind: "task_session",
  taskId,
  role: first.role,
  first: {
    runtimeKind: first.runtimeKind,
    workingDirectory: first.workingDirectory,
    externalSessionId: first.externalSessionId,
  },
});
const chatSession = (id: string, overrides: Partial<WorkspaceSession> = {}): WorkspaceSession => ({
  id,
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  externalSessionId: `${id}-native`,
  roleSnapshot: null,
  executionTarget: { kind: "local_repo_root", workingDirectory: "/repo/worktree" },
  selectedModel: null,
  targetBranch: null,
  manualTitle: null,
  generatedTitle: "Review the cache",
  archivedAt: null,
  createdAt: 1,
  updatedAt: 2,
  ...overrides,
});
const workspaceChat = (sessionId: string): WorkspaceChat => ({
  workspaceId,
  kind: "workspace_session",
  sessionId,
});
const sessionError = (
  externalSessionId: string,
  provenance?: "baseline",
): AgentSessionLiveEnvelope => {
  const envelope: Extract<AgentSessionLiveEnvelope, { type: "transcript_event" }> = {
    type: "transcript_event",
    event: {
      type: "session_error",
      externalSessionId,
      timestamp: "2026-06-10T10:01:00.000Z",
      sessionRef: refOf({ externalSessionId }),
      message: "The model failed.",
    },
  };
  if (provenance) envelope.provenance = provenance;
  return envelope;
};
const fault = (externalSessionId: string, statusUnavailable?: true): AgentSessionLiveEnvelope => {
  const envelope: Extract<AgentSessionLiveEnvelope, { type: "fault" }> = {
    type: "fault",
    runnerId: TEST_RUNNER_ID,
    workspaceId,
    message: "The runtime failed.",
    ref: refOf({ externalSessionId }),
  };
  if (statusUnavailable) envelope.statusUnavailable = statusUnavailable;
  return envelope;
};
const tasksUpdated = (taskIds: string[], removedTaskIds: string[] = []): ExternalTaskSyncEvent => ({
  kind: "tasks_updated",
  eventId: crypto.randomUUID(),
  workspaceId,
  taskIds: [...taskIds, ...removedTaskIds],
  removedTaskIds,
  taskSnapshots: [],
  statusChanges: [],
  boardChanges: null,
  emittedAt: "2026-06-10T10:00:00.000Z",
});

/** Lets the background fibers of the service run. They wait only for other fibers, not for time. */
const settle = Effect.gen(function* () {
  for (let index = 0; index < 50; index += 1) yield* Effect.yieldNow;
});

const REMOTE_RUNNER_ID = "7d1f0c52-3d53-4b0c-8a3e-0f6b1a2c9d10";

const createHarness = (runnerIds: string[]) => {
  const runners = createTestRunnerRegistry(
    runnerIds.map((runnerId) => ({ runnerId, workspaceId })),
  );
  const rows = new Map<string, SessionSnooze>();
  const tasks = new Map<string, { status: string; title: string; records: AgentSessionRecord[] }>();
  const chats = new Map<string, WorkspaceSession>();
  const sideChats: (SideChat & { delegated?: true })[] = [];
  const sessions = new Map<string, AgentSessionLiveSnapshot>();
  const events: Extract<AgentSessionLiveEnvelope, { type: "session_snooze_changed" }>[] = [];
  const notifications: Array<{ workspaceId: string; ended: SnoozeEnded }> = [];
  const health: Array<{ workspaceId: string; kind: SnoozeFailureKind; message: string | null }> =
    [];
  const open = new Set([workspaceId]);
  const failures = { remove: false, attach: false };
  let attaches = 0;
  let taskReads = 0;
  /** Runs while the runner read is in flight, after the read took its sessions. */
  type AttachHooks = {
    duringAttach?: () => void;
    /** The runner whose link closes while it reads its sessions. */
    silentRunner?: string;
  };
  const hooks: AttachHooks = {};
  const store: SessionSnoozeStorePort = {
    set: (snooze) =>
      Effect.sync(() => {
        rows.set(handoffChatKey(snooze.chat), snooze);
      }),
    remove: (chat) =>
      Effect.suspend(() => {
        if (failures.remove)
          return Effect.fail(
            new HostOperationError({ operation: "test.remove", message: "The disk is full." }),
          );
        const key = handoffChatKey(chat);
        const removed = rows.get(key) ?? null;
        rows.delete(key);
        return Effect.succeed(removed);
      }),
    list: (scope) =>
      Effect.sync(() =>
        [...rows.values()].filter(({ chat }) => chat.workspaceId === scope.workspaceId),
      ),
    listAll: () => Effect.sync(() => [...rows.values()]),
    removeDue: (now) =>
      Effect.sync(() => {
        for (const [key, { wakeAt }] of rows)
          if (wakeAt !== null && wakeAt <= now) rows.delete(key);
      }),
  };
  const service = createSessionSnoozeService({
    store,
    tasks: {
      listTasks: ({ taskIds = [] }) =>
        Effect.sync(() => {
          taskReads += 1;
          return taskIds.flatMap((id) => {
            const task = tasks.get(id);
            return task
              ? [
                  taskCardFixture(
                    {
                      artifactSummary: workflowOf(task.status).emptyArtifactSummary(),
                      createdAt: "2026-06-10T10:00:00.000Z",
                      updatedAt: "2026-06-10T10:00:00.000Z",
                      issueType: "bug",
                      id,
                      title: task.title,
                      status: task.status,
                    },
                    workflowOf(task.status),
                  ),
                ]
              : [];
          });
        }),
      agentSessionsListForTasks: ({ taskIds }) =>
        Effect.sync(() =>
          taskIds.map((taskId) => ({ taskId, agentSessions: tasks.get(taskId)?.records ?? [] })),
        ),
    },
    workspaceSessions: {
      listActive: () =>
        Effect.sync(() => [...chats.values()].filter(({ archivedAt }) => archivedAt === null)),
    },
    sideChats: {
      list: (_scope, _filter, includeDelegated) =>
        Effect.sync(() => sideChats.filter((chat) => includeDelegated || !chat.delegated)),
    },
    live: {
      attach: (input) =>
        Effect.suspend(() => {
          if (failures.attach)
            return Effect.fail(
              new HostOperationError({ operation: "test.attach", message: "The runner stopped." }),
            );
          attaches += 1;
          const sessionsAtRead = [...sessions.values()].filter(
            ({ ref }) => ref.runnerId === input.runnerId,
          );
          hooks.duringAttach?.();
          if (hooks.silentRunner === input.runnerId)
            return Effect.gen(function* () {
              yield* runners.detached(yield* runners.registry.resolve(input));
              return yield* new HostOperationError({
                operation: "test.attach",
                message: "The link closed.",
              });
            });
          return Effect.succeed({
            type: "snapshot" as const,
            ...input,
            sessions: sessionsAtRead,
            messageQueues: [],
          });
        }),
    },
    registry: runners.registry,
    listOpenWorkspaceIds: () => Effect.sync(() => [...open]),
    publish: (envelope) => events.push(envelope),
    notifySnoozeEnded: (id, ended) => notifications.push({ workspaceId: id, ended }),
    reportHealth: (id, kind, message) => health.push({ workspaceId: id, kind, message }),
  });
  const addTask = (
    first: AgentSessionRecord,
    { taskId = "task-1", status = "open", records = [first] } = {},
  ) => {
    tasks.set(taskId, { status, title: "Build notifications", records });
    return taskChat(first, taskId);
  };
  const snoozeKeys = () => events.map(({ snooze }) => (snooze ? snooze.wakeAt : "ended"));
  return {
    service,
    rows,
    tasks,
    chats,
    sideChats,
    sessions,
    events,
    notifications,
    health,
    failures,
    addTask,
    snoozeKeys,
    hooks,
    attaches: () => attaches,
    taskReads: () => taskReads,
  };
};
type Harness = ReturnType<typeof createHarness>;

const runTest = (
  body: (h: Harness) => Effect.Effect<void, unknown>,
  prepare?: (h: Harness) => void,
  runnerIds = [TEST_RUNNER_ID],
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const h = createHarness(runnerIds);
      prepare?.(h);
      yield* h.service.initialize();
      yield* settle;
      yield* body(h).pipe(Effect.ensuring(h.service.dispose()));
    }).pipe(Effect.provide(TestClock.layer())),
  );

describe("session snoozes", () => {
  test("a set saves the snooze and publishes it, and a later set replaces it", () =>
    runTest((h) =>
      Effect.gen(function* () {
        const chat = h.addTask(record("build-1"));
        const now = yield* Clock.currentTimeMillis;
        yield* h.service.set({ chat, wakeAt: now + 10 * MINUTE });
        yield* h.service.set({ chat, wakeAt: null });

        expect(h.events).toMatchObject([
          {
            type: "session_snooze_changed",
            workspaceId,
            chat,
            snooze: { wakeAt: now + 10 * MINUTE },
          },
          { chat, snooze: { chat, snoozedAt: now, wakeAt: null } },
        ]);
        expect(yield* h.service.list({ workspaceId })).toEqual([
          { chat, snoozedAt: now, wakeAt: null },
        ]);
      }),
    ));

  test("refuses a wake time that is not in the future", () =>
    runTest((h) =>
      Effect.gen(function* () {
        const chat = h.addTask(record("build-1"));
        const now = yield* Clock.currentTimeMillis;

        const past = yield* Effect.flip(h.service.set({ chat, wakeAt: now }));
        expect(past).toBeInstanceOf(HostValidationError);
        expect(past.message).toBe(SESSION_SNOOZE_FUTURE_TIME_MESSAGE);
        expect(h.events).toEqual([]);
      }),
    ));

  test.each([
    ["an unknown chat", (): AgentChatRef => workspaceChat("chat-1")],
    [
      "a closed task",
      (h: Harness): AgentChatRef => {
        const chat = h.addTask(record("build-1"));
        h.tasks.set("task-1", { ...h.tasks.get("task-1")!, status: "closed" });
        return chat;
      },
    ],
    [
      "an archived chat",
      (h: Harness): AgentChatRef => {
        h.chats.set("chat-1", chatSession("chat-1", { archivedAt: 5 }));
        return workspaceChat("chat-1");
      },
    ],
    [
      "a session of another role",
      (h: Harness): AgentChatRef => ({
        ...h.addTask(record("build-1")),
        role: "spec",
      }),
    ],
    [
      "an unknown first member",
      (h: Harness): AgentChatRef => {
        const chat = h.addTask(record("build-1"));
        return { ...chat, first: { ...chat.first, externalSessionId: "missing" } };
      },
    ],
    [
      "a side chat session of the task",
      (h: Harness): AgentChatRef => {
        const chat = h.addTask(record("build-1"));
        h.sideChats.push({
          id: "side",
          kind: "task_session",
          used: true,
          readOnly: false,
          parent: chat,
          records: [record("side-1")],
          title: "Side question",
        });
        return taskChat(record("side-1"));
      },
    ],
  ])("refuses %s, as the session list leaves it out", (_name, chatOf) =>
    runTest((h) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(h.service.set({ chat: chatOf(h), wakeAt: null }));
        expect(error).toBeInstanceOf(HostValidationError);
        expect(error.message).toContain("Only a session in the session list can snooze.");
        expect(h.rows.size).toBe(0);
        expect(h.events).toEqual([]);
      }),
    ),
  );

  test("a wake ends the snooze once, and a wake without a snooze publishes nothing", () =>
    runTest((h) =>
      Effect.gen(function* () {
        const chat = h.addTask(record("build-1"));
        yield* h.service.set({ chat, wakeAt: null });
        yield* h.service.wake({ chat });
        yield* h.service.wake({ chat });

        expect(h.snoozeKeys()).toEqual([null, "ended"]);
        expect(h.events[1]).not.toHaveProperty("timedWake");
        expect(h.rows.size).toBe(0);
      }),
    ));

  test("the wake time ends the snooze with timedWake and sends Snooze ended", () =>
    runTest((h) =>
      Effect.gen(function* () {
        const first = record("build-1");
        const active = {
          runtimeKind: "claude" as const,
          workingDirectory: "/repo/worktree",
          externalSessionId: "build-2",
        };
        const chat = h.addTask(
          {
            ...first,
            handoff: {
              links: [
                {
                  runnerId: TEST_RUNNER_ID,
                  from: {
                    runtimeKind: "codex",
                    workingDirectory: "/repo/worktree",
                    externalSessionId: "build-1",
                  },
                  to: active,
                  firstMessageId: "m-1",
                  partialHistory: false,
                },
              ],
            },
          },
          { taskId: "task-1" },
        );
        const now = yield* Clock.currentTimeMillis;
        const wakeAt = now + 90 * MINUTE;
        yield* h.service.set({ chat, wakeAt });
        yield* TestClock.adjust(90 * MINUTE - 1);
        yield* settle;
        expect(h.events).toHaveLength(1);
        yield* TestClock.adjust(1);
        yield* settle;

        expect(h.events.at(-1)).toMatchObject({ chat, snooze: null, timedWake: true });
        expect(h.notifications).toEqual([
          {
            workspaceId,
            ended: { chat, wakeAt, session: { runnerId: TEST_RUNNER_ID, ...active } },
          },
        ]);
      }),
    ));

  test("a timed wake of a closed workspace publishes without a notification", () =>
    runTest((h) =>
      Effect.gen(function* () {
        h.chats.set("chat-1", chatSession("chat-1"));
        const chat = workspaceChat("chat-1");
        const now = yield* Clock.currentTimeMillis;
        yield* h.service.set({ chat, wakeAt: now + MINUTE });
        h.service.openWorkspacesChanged([]);
        yield* TestClock.adjust(MINUTE);
        yield* settle;

        expect(h.events.at(-1)).toMatchObject({ chat, snooze: null, timedWake: true });
        expect(h.notifications).toEqual([]);
      }),
    ));

  test("a failed timed wake keeps the snooze, reports it, and tries again a minute later", () =>
    runTest((h) =>
      Effect.gen(function* () {
        h.chats.set("chat-1", chatSession("chat-1"));
        const chat = workspaceChat("chat-1");
        const now = yield* Clock.currentTimeMillis;
        yield* h.service.set({ chat, wakeAt: now + MINUTE });
        h.failures.remove = true;
        yield* TestClock.adjust(MINUTE);
        yield* settle;
        expect(h.rows.size).toBe(1);
        expect(h.health).toMatchObject([
          { workspaceId, message: expect.stringContaining("The disk is full.") },
        ]);

        h.failures.remove = false;
        yield* TestClock.adjust(MINUTE - 1);
        yield* settle;
        expect(h.rows.size).toBe(1);
        yield* TestClock.adjust(1);
        yield* settle;
        expect(h.rows.size).toBe(0);
        expect(h.health.at(-1)).toEqual({ workspaceId, kind: "wake", message: null });
        expect(h.events.at(-1)).toMatchObject({ snooze: null, timedWake: true });
      }),
    ));

  test("startup deletes the past-due snoozes without events and wakes the others on time", () =>
    runTest(
      (h) =>
        Effect.gen(function* () {
          expect(h.rows.size).toBe(1);
          expect(h.events).toEqual([]);
          yield* TestClock.adjust(5 * MINUTE);
          yield* settle;
          expect(h.events).toMatchObject([{ snooze: null, timedWake: true }]);
        }),
      (h) => {
        h.chats.set("chat-1", chatSession("chat-1"));
        h.chats.set("chat-2", chatSession("chat-2"));
        h.rows.set(handoffChatKey(workspaceChat("chat-1")), {
          chat: workspaceChat("chat-1"),
          snoozedAt: -10,
          wakeAt: 0,
        });
        h.rows.set(handoffChatKey(workspaceChat("chat-2")), {
          chat: workspaceChat("chat-2"),
          snoozedAt: -10,
          wakeAt: 5 * MINUTE,
        });
      },
    ));

  describe("early wake", () => {
    test.each([
      ["the active session", "build-1"],
      ["a subagent of the active session", "subagent-1"],
      ["a used side chat", "side-1"],
      ["a subagent of a used side chat", "side-subagent-1"],
    ])("a pending question of %s wakes the snooze", (_name, asking) =>
      runTest((h) =>
        Effect.gen(function* () {
          const first = record("build-1");
          const chat = h.addTask(first);
          h.sideChats.push({
            id: "side",
            kind: "task_session",
            used: true,
            readOnly: false,
            parent: chat,
            records: [record("side-1")],
            title: "Side question",
          });
          h.sessions.set("build-1", live("build-1"));
          h.sessions.set("side-1", live("side-1"));
          yield* h.service.set({ chat, wakeAt: null });
          yield* settle;
          expect(h.events).toHaveLength(1);

          const parent = asking.startsWith("side") ? "side-1" : "build-1";
          h.service.acceptLive({
            type: "session_upsert",
            session: asking.includes("subagent")
              ? live(asking, { ...question, parentExternalSessionId: parent })
              : live(asking, question),
          });
          yield* settle;

          expect(h.events.at(-1)).toMatchObject({ chat, snooze: null });
          expect(h.events.at(-1)).not.toHaveProperty("timedWake");
          expect(h.notifications).toEqual([]);
        }),
      ),
    );

    test("a new subagent of a saved delegated session wakes only the snoozed root", () =>
      runTest((h) =>
        Effect.gen(function* () {
          for (const id of ["root", "other"]) h.chats.set(id, chatSession(id));
          h.sideChats.push({
            id: "review",
            kind: "workspace_session",
            delegated: true,
            used: true,
            readOnly: false,
            parent: workspaceChat("root"),
            record: chatSession("review"),
          });
          for (const id of ["root", "other"])
            yield* h.service.set({ chat: workspaceChat(id), wakeAt: null });
          yield* settle;

          h.service.acceptLive({
            type: "subagent_link_changed",
            runnerId: TEST_RUNNER_ID,
            workspaceId,
            subagentId: "check",
            link: {
              kind: "workspace_session",
              subagentId: "check",
              title: "Check tests",
              parent: workspaceChat("review"),
              child: workspaceChat("check"),
              record: chatSession("check", { runtimeKind: "claude" }),
            },
          });
          h.service.acceptLive({
            type: "session_upsert",
            session: live("check-native", {
              ...question,
              ref: { ...refOf({ externalSessionId: "check-native" }), runtimeKind: "claude" },
            }),
          });
          yield* settle;
          expect(h.events.slice(2)).toMatchObject([{ chat: workspaceChat("root"), snooze: null }]);
          expect(h.notifications).toEqual([]);
        }),
      ));

    test("pending input of an unused or read-only side chat does not wake", () =>
      runTest((h) =>
        Effect.gen(function* () {
          const chat = h.addTask(record("build-1"));
          for (const [id, used, readOnly] of [
            ["side-1", false, false],
            ["side-2", true, true],
          ] as const)
            h.sideChats.push({
              id,
              kind: "task_session",
              used,
              readOnly,
              parent: chat,
              records: [record(id)],
              title: "Side question",
            });
          yield* h.service.set({ chat, wakeAt: null });
          for (const id of ["side-1", "side-2"])
            h.service.acceptLive({ type: "session_upsert", session: live(id, question) });
          yield* settle;

          expect(h.events).toHaveLength(1);
        }),
      ));

    test("a set while the session asks a question wakes at once", () =>
      runTest((h) =>
        Effect.gen(function* () {
          h.chats.set("chat-1", chatSession("chat-1"));
          h.sessions.set("chat-1-native", live("chat-1-native", question));
          const chat = workspaceChat("chat-1");
          yield* h.service.set({ chat, wakeAt: null });
          yield* settle;

          expect(h.snoozeKeys()).toEqual([null, "ended"]);
        }),
      ));

    test("a live question during the runner read wakes, although the read is older", () =>
      runTest((h) =>
        Effect.gen(function* () {
          h.chats.set("chat-1", chatSession("chat-1"));
          h.sessions.set("chat-1-native", live("chat-1-native"));
          h.hooks.duringAttach = () =>
            h.service.acceptLive({
              type: "session_upsert",
              session: live("chat-1-native", question),
            });
          yield* h.service.set({ chat: workspaceChat("chat-1"), wakeAt: null });
          yield* settle;

          expect(h.snoozeKeys()).toEqual([null, "ended"]);
        }),
      ));

    test("a Blocked task wakes the conversation that it marks when no session works", () =>
      runTest((h) =>
        Effect.gen(function* () {
          const older = record("build-0", { startedAt: "2026-06-10T09:00:00.000Z" });
          const first = record("build-1");
          const chat = h.addTask(first, { records: [older, first] });
          h.sessions.set("build-1", live("build-1", { activity: "running" }));
          yield* h.service.set({ chat, wakeAt: null });
          h.tasks.set("task-1", { ...h.tasks.get("task-1")!, status: "blocked" });
          h.service.acceptTask(tasksUpdated(["task-1"]));
          yield* settle;
          // A working session shows the task, so the task marks no session.
          expect(h.events).toHaveLength(1);

          h.service.acceptLive({ type: "session_upsert", session: live("build-1") });
          yield* settle;
          expect(h.events.at(-1)).toMatchObject({ chat, snooze: null });
        }),
      ));

    test("a Blocked task that marks another conversation does not wake", () =>
      runTest((h) =>
        Effect.gen(function* () {
          const first = record("build-1", { startedAt: "2026-06-10T09:00:00.000Z" });
          const newer = record("build-2");
          const chat = h.addTask(first, { status: "blocked", records: [first, newer] });
          yield* h.service.set({ chat, wakeAt: null });
          yield* settle;

          expect(h.events).toHaveLength(1);
        }),
      ));

    test("a question in a subagent of another session keeps a Blocked task on that session", () =>
      runTest((h) =>
        Effect.gen(function* () {
          const older = record("build-1", { startedAt: "2026-06-10T09:00:00.000Z" });
          const snoozed = record("build-2");
          const chat = h.addTask(snoozed, { status: "blocked", records: [older, snoozed] });
          h.sessions.set("build-1", live("build-1"));
          h.sessions.set(
            "subagent-1",
            live("subagent-1", { ...question, parentExternalSessionId: "build-1" }),
          );
          yield* h.service.set({ chat, wakeAt: null });
          yield* settle;
          // Clients count the subagent question for build-1, so the task marks no session.
          expect(h.events).toHaveLength(1);

          h.service.acceptLive({ type: "session_upsert", session: live("subagent-1") });
          yield* settle;
          expect(h.events.at(-1)).toMatchObject({ chat, snooze: null });
        }),
      ));

    test("a live session error of the active session or a used side chat wakes", () =>
      runTest((h) =>
        Effect.gen(function* () {
          h.chats.set("chat-1", chatSession("chat-1"));
          h.chats.set("chat-2", chatSession("chat-2"));
          h.sideChats.push({
            id: "side",
            kind: "workspace_session",
            used: true,
            readOnly: false,
            parent: workspaceChat("chat-2"),
            record: chatSession("side-chat"),
          });
          for (const id of ["chat-1", "chat-2"])
            yield* h.service.set({ chat: workspaceChat(id), wakeAt: null });
          yield* settle;

          h.service.acceptLive(sessionError("chat-1-native"));
          h.service.acceptLive(sessionError("side-chat-native"));
          yield* settle;

          expect(h.events.slice(2)).toMatchObject([
            { chat: workspaceChat("chat-1"), snooze: null },
            { chat: workspaceChat("chat-2"), snooze: null },
          ]);
        }),
      ));

    test("a fault without a lost status wakes", () =>
      runTest((h) =>
        Effect.gen(function* () {
          const chat = h.addTask(record("build-1"));
          yield* h.service.set({ chat, wakeAt: null });
          h.service.acceptLive(fault("build-1"));
          yield* settle;

          expect(h.snoozeKeys()).toEqual([null, "ended"]);
        }),
      ));

    test.each([
      ["a subagent of the active session", "build-1", undefined, true],
      ["a subagent of a used side chat", "side-1", undefined, true],
      ["a lost status of a subagent", "build-1", true, false],
    ] as const)("a fault of %s wakes when the row shows it", (_name, parent, lost, wakes) =>
      runTest((h) =>
        Effect.gen(function* () {
          const chat = h.addTask(record("build-1"));
          h.sideChats.push({
            id: "side",
            kind: "task_session",
            used: true,
            readOnly: false,
            parent: chat,
            records: [record("side-1")],
            title: "Side question",
          });
          h.sessions.set("build-1", live("build-1"));
          h.sessions.set("side-1", live("side-1"));
          yield* h.service.set({ chat, wakeAt: null });
          h.service.acceptLive({
            type: "session_upsert",
            session: live("subagent-1", { parentExternalSessionId: parent }),
          });
          h.service.acceptLive(fault("subagent-1", lost));
          yield* settle;

          expect(h.snoozeKeys()).toEqual(wakes ? [null, "ended"] : [null]);
        }),
      ),
    );

    test("a session that the runtime removes during the runner read stays removed", () =>
      runTest((h) =>
        Effect.gen(function* () {
          h.chats.set("chat-1", chatSession("chat-1"));
          // The runner read is older than the removal, so its question is gone.
          h.sessions.set("chat-1-native", live("chat-1-native", question));
          h.hooks.duringAttach = () =>
            h.service.acceptLive({
              type: "session_removed",
              ref: refOf({ externalSessionId: "chat-1-native" }),
            });
          yield* h.service.set({ chat: workspaceChat("chat-1"), wakeAt: null });
          yield* settle;

          expect(h.snoozeKeys()).toEqual([null]);
        }),
      ));

    test("a message that the user sends wakes its conversation without a notification", () =>
      runTest((h) =>
        Effect.gen(function* () {
          h.chats.set("chat-1", chatSession("chat-1"));
          h.chats.set("chat-2", chatSession("chat-2"));
          h.chats.set("chat-3", chatSession("chat-3"));
          h.sideChats.push({
            id: "side",
            kind: "workspace_session",
            used: true,
            readOnly: false,
            parent: workspaceChat("chat-2"),
            record: chatSession("side-chat"),
          });
          for (const id of ["chat-1", "chat-2", "chat-3"])
            yield* h.service.set({ chat: workspaceChat(id), wakeAt: null });
          yield* settle;

          h.service.acceptUserMessage({ session: refOf({ externalSessionId: "chat-1-native" }) });
          h.service.acceptUserMessage({
            session: refOf({ externalSessionId: "side-chat-native" }),
          });
          h.service.acceptUserMessage({ session: refOf({ externalSessionId: "other-native" }) });
          yield* settle;
          expect(h.events.slice(3)).toEqual([
            expect.objectContaining({ chat: workspaceChat("chat-1"), snooze: null }),
            expect.objectContaining({ chat: workspaceChat("chat-2"), snooze: null }),
          ]);
          expect(h.events.slice(3).some((event) => event.timedWake)).toBe(false);

          // A runtime switch names the conversation itself.
          h.service.acceptUserMessage({ chat: workspaceChat("chat-3") });
          yield* settle;
          expect(h.events.at(-1)).toMatchObject({ chat: workspaceChat("chat-3"), snooze: null });
          expect(h.notifications).toEqual([]);
        }),
      ));

    test("a failed watch check reports it until a later check succeeds", () =>
      runTest((h) =>
        Effect.gen(function* () {
          h.chats.set("chat-1", chatSession("chat-1"));
          h.failures.attach = true;
          yield* h.service.set({ chat: workspaceChat("chat-1"), wakeAt: null });
          yield* settle;
          expect(h.health).toMatchObject([
            {
              workspaceId,
              kind: "watch",
              message: expect.stringContaining("The runner stopped."),
            },
          ]);

          h.failures.attach = false;
          yield* h.service.set({ chat: workspaceChat("chat-1"), wakeAt: null });
          yield* settle;
          expect(h.health.at(-1)).toEqual({ workspaceId, kind: "watch", message: null });
        }),
      ));

    test("a runner that stops to answer does not hide a question on another runner", () =>
      runTest(
        (h) =>
          Effect.gen(function* () {
            h.chats.set("chat-1", chatSession("chat-1"));
            h.sessions.set("chat-1", live("chat-1-native", question));
            h.hooks.silentRunner = REMOTE_RUNNER_ID;
            yield* h.service.set({ chat: workspaceChat("chat-1"), wakeAt: null });
            yield* settle;
            expect(h.health).toEqual([]);
            expect(h.snoozeKeys().at(-1)).toBe("ended");
          }),
        undefined,
        [TEST_RUNNER_ID, REMOTE_RUNNER_ID],
      ));

    test("a task event reported twice reads the saved data once", () =>
      runTest((h) =>
        Effect.gen(function* () {
          const chat = h.addTask(record("build-1"));
          yield* h.service.set({ chat, wakeAt: null });
          yield* settle;
          const reads = h.taskReads();

          // One task mutation reports its event before and after it reads the snapshots.
          const event = tasksUpdated(["task-1"]);
          h.service.acceptTask(event);
          yield* settle;
          h.service.acceptTask(event);
          yield* settle;
          expect(h.taskReads() - reads).toBe(1);
        }),
      ));

    test("task changes that arrive while a check runs join one next check", () =>
      runTest((h) =>
        Effect.gen(function* () {
          const chat = h.addTask(record("build-1"));
          h.hooks.duringAttach = () => {
            h.service.acceptTask(tasksUpdated(["task-1"]));
            h.service.acceptTask(tasksUpdated(["task-1"]));
          };
          yield* h.service.set({ chat, wakeAt: null });
          yield* settle;

          // The set reads once to check the conversation and once in its check. The two changes
          // share the next check.
          expect(h.taskReads()).toBe(3);
        }),
      ));

    test.each([
      ["a replayed session error", sessionError("build-1", "baseline")],
      ["a lost status", fault("build-1", true)],
      ["an idle session", { type: "session_upsert", session: live("build-1") }],
      ["a new turn", { type: "session_upsert", session: live("build-1", { activity: "running" }) }],
      ["an error of another session", sessionError("other-1")],
    ] satisfies Array<[string, AgentSessionLiveEnvelope]>)("%s does not wake", (_name, envelope) =>
      runTest((h) =>
        Effect.gen(function* () {
          const chat = h.addTask(record("build-1"));
          yield* h.service.set({ chat, wakeAt: null });
          h.service.acceptLive(envelope);
          yield* settle;

          expect(h.events).toHaveLength(1);
        }),
      ),
    );

    test("a closed workspace does not wake early, and its reopen checks pending input", () =>
      runTest((h) =>
        Effect.gen(function* () {
          const chat = h.addTask(record("build-1"));
          yield* h.service.set({ chat, wakeAt: null });
          h.service.openWorkspacesChanged([]);
          h.service.acceptLive(sessionError("build-1"));
          h.service.acceptLive({ type: "session_upsert", session: live("build-1", question) });
          yield* settle;
          expect(h.events).toHaveLength(1);

          h.sessions.set("build-1", live("build-1", question));
          const attaches = h.attaches();
          h.service.openWorkspacesChanged([workspaceId]);
          yield* settle;
          expect(h.attaches()).toBe(attaches + 1);
          expect(h.events.at(-1)).toMatchObject({ chat, snooze: null });
        }),
      ));
  });

  describe("end on leave", () => {
    test("an archive of the chat ends its snooze", () =>
      runTest((h) =>
        Effect.gen(function* () {
          h.chats.set("chat-1", chatSession("chat-1"));
          const chat = workspaceChat("chat-1");
          yield* h.service.set({ chat, wakeAt: null });
          h.service.acceptWorkspaceSession(workspaceId, chatSession("chat-1", { archivedAt: 5 }));
          yield* settle;

          expect(h.snoozeKeys()).toEqual([null, "ended"]);
          expect(h.rows.size).toBe(0);
        }),
      ));

    test("a removed runner ends the snoozes of its sessions only", () =>
      runTest((h) =>
        Effect.gen(function* () {
          h.chats.set("lost", chatSession("lost"));
          h.chats.set("kept", chatSession("kept"));
          for (const id of ["lost", "kept"])
            yield* h.service.set({ chat: workspaceChat(id), wakeAt: null });
          h.chats.delete("lost");
          h.service.acceptRunnerRemoval();
          yield* settle;

          expect(h.events.at(-1)).toMatchObject({ chat: workspaceChat("lost"), snooze: null });
          expect([...h.rows.keys()]).toEqual([handoffChatKey(workspaceChat("kept"))]);
        }),
      ));

    test.each([
      [
        "closes",
        (h: Harness) => h.tasks.set("task-1", { ...h.tasks.get("task-1")!, status: "closed" }),
        [],
      ],
      ["is removed", (h: Harness) => h.tasks.delete("task-1"), ["task-1"]],
      [
        "loses the session in a role reset",
        (h: Harness) => h.tasks.set("task-1", { ...h.tasks.get("task-1")!, records: [] }),
        [],
      ],
    ] as const)("a task that %s ends the snoozes of its conversations", (_name, change, removed) =>
      runTest((h) =>
        Effect.gen(function* () {
          const chat = h.addTask(record("build-1"));
          yield* h.service.set({ chat, wakeAt: null });
          change(h);
          h.service.acceptTask(tasksUpdated(removed.length > 0 ? [] : ["task-1"], [...removed]));
          yield* settle;

          expect(h.snoozeKeys()).toEqual([null, "ended"]);
        }),
      ),
    );

    test("a task change that keeps the conversation keeps the snooze", () =>
      runTest((h) =>
        Effect.gen(function* () {
          const chat = h.addTask(record("build-1"));
          yield* h.service.set({ chat, wakeAt: null });
          h.service.acceptTask(tasksUpdated(["task-1"]));
          yield* settle;

          expect(h.events).toHaveLength(1);
        }),
      ));
  });
});
