import { expect, onTestFinished, test } from "bun:test";
import { ROUTINE_RUN_HISTORY_LIMIT } from "@openducktor/contracts";
import { Effect } from "effect";
import { routineSettings } from "../../application/routines/test-support/routine-harness";
import { workspaceSessionRecord } from "../../test-support/workspace-session-fixture";
import { createSqliteRoutineStore } from "./sqlite-routine-store";
import { createSqliteTaskStoreHarness } from "./sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "./sqlite-workspace-session-store";

const run = Effect.runPromise;

const setup = async () => {
  const h = await createSqliteTaskStoreHarness();
  onTestFinished(h.cleanup);
  const store = createSqliteRoutineStore(h.withHostDatabase);
  const chats = createSqliteWorkspaceSessionStore(h);
  const ref = { ...h.scope, routineId: "routine-1" };
  await run(
    store.create(
      { id: ref.routineId, ...h.scope, settings: routineSettings(), state: "active", nextRunAt: 1 },
      0,
    ),
  );
  const addRun = (dueAt: number, sessionId: string | null = null) =>
    run(
      store.change(ref, dueAt, () =>
        Effect.succeed({
          runs: [
            {
              id: `run-${dueAt}`,
              trigger: "schedule" as const,
              dueAt,
              result: "started" as const,
              reason: null,
              sessionId,
              startedAt: dueAt,
            },
          ],
        }),
      ),
    );
  return { ...h, store, chats, ref, addRun };
};

test("keeps the newest runs, and an older run while its session is not archived", async () => {
  const h = await setup();
  const ownershipScope = { catalogRevision: 0, workspaces: [h.scope] };
  for (const id of ["open", "archived"])
    await run(h.chats.create({ ...h.scope, ownershipScope, session: workspaceSessionRecord(id) }));
  await run(h.chats.archive({ ...h.scope, sessionId: "archived", archivedAt: 1 }));
  await h.addRun(1, "open");
  await h.addRun(2, "archived");
  for (let dueAt = 3; dueAt <= ROUTINE_RUN_HISTORY_LIMIT + 3; dueAt += 1) await h.addRun(dueAt);

  const shown = await run(h.store.listRuns(h.ref));
  expect(shown).toHaveLength(ROUTINE_RUN_HISTORY_LIMIT);
  expect(shown[0]!.dueAt).toBe(ROUTINE_RUN_HISTORY_LIMIT + 3);
  expect(await run(h.store.listOpenSessions(h.ref))).toMatchObject([
    { dueAt: 1, session: { archived: false } },
  ]);
  await run(h.chats.archive({ ...h.scope, sessionId: "open", archivedAt: 1 }));
  await h.addRun(500);
  const saved = await run(
    h.withHostDatabase("test.count", (session) =>
      session.execute((db) => db.values("select count(*) from routine_runs"), "test.count"),
    ),
  );
  expect(saved).toEqual([[ROUTINE_RUN_HISTORY_LIMIT]]);
});

test("the history mixes the runs of all Routines by time, without closed workspaces", async () => {
  const h = await setup();
  await h.addRun(10);
  await h.addRun(30);
  const other = { ...h.scope, routineId: "routine-2" };
  await run(
    h.store.create(
      {
        id: other.routineId,
        ...h.scope,
        settings: routineSettings(),
        state: "active",
        nextRunAt: 1,
      },
      0,
    ),
  );
  await run(
    h.store.change(other, 20, () =>
      Effect.succeed({
        runs: [
          {
            id: "manual",
            trigger: "manual" as const,
            dueAt: null,
            result: "started" as const,
            reason: null,
            sessionId: null,
            startedAt: 20,
          },
        ],
      }),
    ),
  );
  const ids = async (workspaceId: string | null) =>
    (await run(h.store.listHistory(workspaceId))).map(({ id }) => id);
  expect(await ids(null)).toEqual(["run-30", "manual", "run-10"]);
  expect(await ids("another-workspace")).toEqual([]);
  await run(
    h.withHostDatabase("test.close", (session) =>
      session.execute((db) => db.run("update workspaces set closed = 1"), "test.close"),
    ),
  );
  expect(await ids(null)).toEqual([]);
});

test("one due time never gets two runs", async () => {
  const h = await setup();
  await h.addRun(1);
  await expect(h.addRun(1)).rejects.toThrow();
  expect(await run(h.store.listRuns(h.ref))).toHaveLength(1);
});

test("a delete removes the history and keeps the sessions", async () => {
  const h = await setup();
  const ownershipScope = { catalogRevision: 0, workspaces: [h.scope] };
  await run(
    h.chats.create({ ...h.scope, ownershipScope, session: workspaceSessionRecord("chat") }),
  );
  await h.addRun(1, "chat");
  expect(await run(h.store.delete(h.ref))).toBe(true);
  expect(await run(h.store.listLastRuns())).toEqual(new Map());
  expect(await run(h.chats.listIds(h.scope))).toEqual(["chat"]);
  expect(await run(h.store.delete(h.ref))).toBe(false);
});

test("a skipped run finds its blocking session after the run of that session left the history", async () => {
  const h = await setup();
  const ownershipScope = { catalogRevision: 0, workspaces: [h.scope] };
  await run(
    h.chats.create({ ...h.scope, ownershipScope, session: workspaceSessionRecord("chat") }),
  );
  const blocked = {
    id: "blocked",
    trigger: "schedule" as const,
    dueAt: 2,
    result: "skipped" as const,
    reason: {
      code: "previous_run_active" as const,
      message: "An earlier session still works.",
      blockingSessionId: "chat",
    },
    sessionId: null,
    startedAt: null,
  };
  await run(h.store.change(h.ref, 2, () => Effect.succeed({ runs: [blocked] })));
  const shown = async () => (await run(h.store.listRuns(h.ref)))[0]!.blockingSession;
  expect(await shown()).toEqual({ id: "chat", archived: false });
  await run(h.chats.archive({ ...h.scope, sessionId: "chat", archivedAt: 1 }));
  expect(await shown()).toEqual({ id: "chat", archived: true });
});

test("a full history still tells which problems are new since the last started run", async () => {
  const h = await setup();
  const problem = (dueAt: number, message: string) => ({
    id: `run-${dueAt}`,
    trigger: "schedule" as const,
    dueAt,
    result: "missed" as const,
    reason: { code: "host_unavailable" as const, message },
    sessionId: null,
    startedAt: null,
  });
  const add = (...runs: ReturnType<typeof problem>[]) =>
    run(h.store.change(h.ref, runs[0]!.dueAt, () => Effect.succeed({ runs })));
  const isNew = async (dueAt: number) =>
    (await run(h.store.listNewProblems(h.ref.routineId, [`run-${dueAt}`]))).length === 1;
  await add(problem(1, "First"));
  await h.addRun(2);
  await add(problem(3, "First"));
  expect(await isNew(3)).toBe(true);
  await add(
    ...Array.from({ length: ROUTINE_RUN_HISTORY_LIMIT }, (_, index) =>
      problem(10 + index, "Second"),
    ),
  );
  await add(
    ...Array.from({ length: ROUTINE_RUN_HISTORY_LIMIT }, (_, index) =>
      problem(200 + index, index === 0 ? "First" : "Second"),
    ),
  );
  expect([await isNew(200), await isNew(201)]).toEqual([false, false]);
  // A later start makes each problem new again.
  await h.addRun(400);
  await add(problem(401, "First"));
  expect(await isNew(401)).toBe(true);
});
