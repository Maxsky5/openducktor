import { describe, expect, test } from "bun:test";
import type { AgentSessionLiveSnapshot } from "@openducktor/contracts";
import { Deferred, Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { waitFor } from "../../test-support/wait-for";
import { createRoutineHarness, routineSettings } from "./test-support/routine-harness";

const once = (localDateTime: string) => ({ kind: "once", localDateTime, timeZone: "UTC" }) as const;
const hourly = { kind: "hourly", minute: 0, timeZone: "UTC" } as const;

describe("Routine due times", () => {
  test("starts a session at the due time with the saved settings, without a client", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:00Z");
    await h.start();
    const routine = await h.create({
      prompt: "Review the changes.",
      workLocation: "current_checkout",
    });
    expect(routine).toMatchObject({
      state: "active",
      scheduleText: "Every day at 08:00",
      nextRunAt: "2027-01-04T08:00:00.000Z",
      lastRun: null,
    });
    await h.goTo("2027-01-04T08:00:00Z");
    await waitFor(async () => (await h.results(routine.id)).includes("2027-01-04T08:00 started"));
    expect(h.launches).toMatchObject([
      {
        title: "Morning review",
        location: "local_repo_root",
        selectedModel: { modelId: "opus", variant: "high" },
        parts: [{ kind: "text", text: "Review the changes." }],
      },
    ]);
    const [saved] = await h.run(h.service.list());
    expect(saved).toMatchObject({
      nextRunAt: "2027-01-05T08:00:00.000Z",
      lastRun: { result: "started", session: { id: h.launches[0]!.sessionId, archived: false } },
    });
    expect(h.problems).toEqual([]);
  });

  test("starts the latest passed due time late, once, and the earlier ones are missed", async () => {
    const h = await createRoutineHarness("2027-01-04T07:30:00Z");
    const routine = await h.create({ schedule: hourly });
    await h.goTo("2027-01-04T10:20:00Z");
    await h.start();
    await waitFor(async () => (await h.results(routine.id)).length === 3);
    await waitFor(async () => (await h.results(routine.id)).at(-1) === "2027-01-04T10:00 started");
    expect(await h.results(routine.id)).toEqual([
      "2027-01-04T08:00 missed host_unavailable",
      "2027-01-04T09:00 missed host_unavailable",
      "2027-01-04T10:00 started",
    ]);
    expect(h.launches).toHaveLength(1);
    // Both missed runs have one cause, so they give one notification.
    expect(h.problems).toHaveLength(1);
  });

  test("misses a due time more than 12 hours later", async () => {
    const h = await createRoutineHarness("2027-01-04T07:30:00Z");
    const routine = await h.create();
    await h.goTo("2027-01-04T20:00:01Z");
    await h.start();
    await waitFor(async () => (await h.results(routine.id)).length === 1);
    expect(await h.results(routine.id)).toEqual(["2027-01-04T08:00 missed host_unavailable"]);
    expect(h.launches).toEqual([]);
  });

  test("a check that ends after the limit misses the due time and starts no session", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    const routine = await h.create();
    // The last moment of the limit still starts, so the check passes the first test of the limit.
    await h.goTo("2027-01-04T20:00:00Z");
    h.state.readHarness = () =>
      Effect.promise(() => h.goTo("2027-01-04T20:00:00.001Z")).pipe(Effect.asVoid);
    await h.start();
    await waitFor(async () => (await h.results(routine.id)).length === 1);
    expect(await h.results(routine.id)).toEqual(["2027-01-04T08:00 missed host_unavailable"]);
    expect(h.launches).toEqual([]);
    expect(h.problems).toHaveLength(1);
  });

  test("the last moment of the limit still starts the run", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    const routine = await h.create();
    await h.goTo("2027-01-04T20:00:00Z");
    await h.start();
    await waitFor(async () => (await h.results(routine.id)).includes("2027-01-04T08:00 started"));
  });

  test("two hosts with the same data start a due time once", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    const other = h.createService();
    await h.start();
    await h.run(other.initialize());
    const routine = await h.create();
    other.workspacesChanged();
    await h.goTo("2027-01-04T08:00:00Z");
    await waitFor(async () => (await h.results(routine.id)).includes("2027-01-04T08:00 started"));
    await h.goTo("2027-01-04T08:05:00Z");
    await Bun.sleep(20);
    expect(await h.results(routine.id)).toEqual(["2027-01-04T08:00 started"]);
    expect(h.launches).toHaveLength(1);
    await h.run(other.dispose());
  });

  test("a host that stopped during the start leaves a failed run, and never repeats it", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    const stopped = h.createService();
    h.state.launch = ({ sessionId }) => h.saveSession(sessionId).pipe(Effect.andThen(Effect.never));
    await h.run(stopped.initialize());
    const routine = await h.create();
    stopped.workspacesChanged();
    await h.goTo("2027-01-04T08:00:00Z");
    await waitFor(async () => (await h.run(h.sessions.listIds(h.database.scope))).length === 1);
    await h.run(stopped.dispose());
    expect(await h.results(routine.id)).toEqual(["2027-01-04T08:00 starting"]);

    await h.start();
    await waitFor(async () => (await h.results(routine.id))[0]!.includes("failed"));
    expect(await h.results(routine.id)).toEqual(["2027-01-04T08:00 failed host_stopped"]);
    expect(h.launches).toHaveLength(1);
    expect(h.problems).toMatchObject([
      { reason: { code: "host_stopped" }, sessionId: h.launches[0]!.sessionId },
    ]);
  });
});

describe("Routine waits", () => {
  test("waits for its offline runner, shows it, and starts when the runner returns", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    await h.start();
    const routine = await h.create();
    await h.disconnectRunner();
    await h.goTo("2027-01-04T08:00:00Z");
    const waiting = async () => (await h.run(h.service.list()))[0]!.waiting;
    await waitFor(async () => (await waiting()) !== null);
    expect(await waiting()).toMatchObject({
      dueAt: "2027-01-04T08:00:00.000Z",
      until: "2027-01-04T20:00:00.000Z",
    });
    expect(await h.results(routine.id)).toEqual([]);
    await h.goTo("2027-01-04T11:00:00Z");
    await h.connectRunner();
    h.service.readinessChanged();
    await waitFor(async () => (await h.results(routine.id)).includes("2027-01-04T08:00 started"));
    expect(await waiting()).toBeNull();
  });

  test("a runner that does not return in time misses the run, with its name", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    await h.start();
    const routine = await h.create();
    await h.disconnectRunner();
    await h.goTo("2027-01-04T08:00:00Z");
    await waitFor(async () => (await h.run(h.service.list()))[0]!.waiting !== null);
    await h.goTo("2027-01-04T20:00:30Z");
    await waitFor(async () => (await h.results(routine.id)).length === 1);
    expect(await h.results(routine.id)).toEqual(["2027-01-04T08:00 missed runner_unavailable"]);
    expect(h.problems[0]!.reason.message).toContain("Desk Mac");
  });

  test("waits for a harness that starts", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    await h.start();
    const routine = await h.create();
    h.state.harness = "starting";
    await h.goTo("2027-01-04T08:00:00Z");
    await waitFor(async () => (await h.run(h.service.list()))[0]!.waiting !== null);
    h.state.harness = "ready";
    h.service.readinessChanged();
    await waitFor(async () => (await h.results(routine.id)).includes("2027-01-04T08:00 started"));
  });
});

describe("Routine overlap", () => {
  test.each([
    ["works", { activity: "running" }],
    ["waits for an answer", { pendingQuestions: [{ requestId: "q1", questions: [] }] }],
    [
      "has a background task",
      {
        backgroundTasks: [{ taskId: "t1", kind: "command", title: "dev", stop: { allowed: true } }],
      },
    ],
  ] satisfies [string, Partial<AgentSessionLiveSnapshot>][])(
    "skips a run while the earlier session %s",
    async (_case, snapshot) => {
      const h = await createRoutineHarness("2027-01-04T07:59:59Z");
      await h.start();
      const routine = await h.create({ schedule: hourly });
      await h.goTo("2027-01-04T08:00:00Z");
      await waitFor(async () => (await h.results(routine.id)).includes("2027-01-04T08:00 started"));
      const earlier = h.launches[0]!.sessionId!;
      h.live.set(h.nativeId(earlier), snapshot);
      await h.goTo("2027-01-04T09:00:00Z");
      await waitFor(async () => (await h.results(routine.id)).length === 2);
      const [latest] = await h.run(h.service.listRuns(h.ref(routine.id)));
      expect(latest).toMatchObject({
        result: "skipped",
        reason: { code: "previous_run_active" },
        blockingSession: { id: earlier, archived: false },
      });
      // An archived session does not block.
      await h.run(h.sessions.archive({ ...h.database.scope, sessionId: earlier, archivedAt: 1 }));
      await h.goTo("2027-01-04T10:00:00Z");
      await waitFor(async () => (await h.results(routine.id)).includes("2027-01-04T10:00 started"));
      expect(h.problems).toEqual([]);
    },
  );

  test("a planned auto-resume of an earlier session blocks", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    await h.start();
    const routine = await h.create({ schedule: hourly });
    await h.goTo("2027-01-04T08:00:00Z");
    await waitFor(async () => (await h.results(routine.id)).includes("2027-01-04T08:00 started"));
    h.plannedResumes.add(h.nativeId(h.launches[0]!.sessionId!));
    await h.goTo("2027-01-04T09:00:00Z");
    await waitFor(async () =>
      (await h.results(routine.id)).includes("2027-01-04T09:00 skipped previous_run_active"),
    );
  });

  test("a session that works only in another host blocks a run, and a cleanup keeps it", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    await h.start();
    const routine = await h.create({ schedule: hourly, sessionsToKeep: 1 });
    await h.goTo("2027-01-04T08:00:00Z");
    await waitFor(async () => (await h.results(routine.id)).includes("2027-01-04T08:00 started"));
    const earlier = h.launches[0]!.sessionId!;
    const otherLive = new Map([[h.nativeId(earlier), { activity: "running" as const }]]);
    h.createService(otherLive);

    await h.goTo("2027-01-04T09:00:00Z");
    await waitFor(async () => (await h.results(routine.id)).length === 2);
    expect((await h.run(h.service.listRuns(h.ref(routine.id))))[0]).toMatchObject({
      result: "skipped",
      reason: { code: "previous_run_active" },
      blockingSession: { id: earlier, archived: false },
    });
    await expect(h.run(h.service.runNow(h.ref(routine.id)))).rejects.toThrow("earlier run");

    // The other host starts work in the earlier session while the next run starts.
    otherLive.clear();
    const { launch } = h.state;
    h.state.launch = (request) =>
      launch(request).pipe(
        Effect.tap(() =>
          Effect.sync(() => otherLive.set(h.nativeId(earlier), { activity: "running" })),
        ),
      );
    await h.goTo("2027-01-04T10:00:00Z");
    await waitFor(async () => (await h.results(routine.id)).includes("2027-01-04T10:00 started"));
    await waitFor(() => h.keptForPeer.includes(earlier));
    expect(h.archived).toEqual([]);

    otherLive.clear();
    h.state.launch = launch;
    await h.goTo("2027-01-04T11:00:00Z");
    await waitFor(() => h.archived.includes(earlier));
  });

  test("skips a due time while an earlier run still starts", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    await h.start();
    const routine = await h.create({ schedule: hourly });
    const ready = Deferred.makeUnsafe<void>();
    const launch = h.state.launch;
    h.state.launch = (request) => Deferred.await(ready).pipe(Effect.andThen(launch(request)));
    await h.goTo("2027-01-04T08:00:00Z");
    await waitFor(() => h.launches.length === 1);
    await h.goTo("2027-01-04T09:00:00Z");
    await waitFor(async () => (await h.results(routine.id)).length === 2);
    await h.run(Deferred.succeed(ready, undefined));
    await waitFor(async () => (await h.results(routine.id))[0] === "2027-01-04T08:00 started");
    expect(await h.results(routine.id)).toEqual([
      "2027-01-04T08:00 started",
      "2027-01-04T09:00 skipped previous_run_active",
    ]);
  });
});

describe("Routine failures", () => {
  test("a failed start gives one notification until a run starts again", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    await h.start();
    const routine = await h.create({ schedule: hourly });
    const launch = h.state.launch;
    const failure = { message: "The model is disabled.", cleanupErrors: [] };
    h.state.launch = () => Effect.succeed({ status: "failed", failure });
    for (const hour of ["08", "09"]) {
      await h.goTo(`2027-01-04T${hour}:00:00Z`);
      await waitFor(async () =>
        (await h.results(routine.id)).includes(`2027-01-04T${hour}:00 failed launch_failed`),
      );
    }
    expect(h.problems).toMatchObject([
      { routineName: "Morning review", reason: { message: "The model is disabled." } },
    ]);
    h.state.launch = launch;
    await h.goTo("2027-01-04T10:00:00Z");
    await waitFor(async () => (await h.results(routine.id)).includes("2027-01-04T10:00 started"));
    h.state.launch = () => Effect.succeed({ status: "failed", failure });
    await h.goTo("2027-01-04T11:00:00Z");
    await waitFor(() => h.problems.length === 2);
    expect((await h.run(h.service.list()))[0]!.state).toBe("active");
  });

  test("a check that fails on each pass reports once, and names its cause in the missed run", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    await h.start();
    const routine = await h.create({ schedule: hourly });
    let failedChecks = 0;
    h.state.askPeers = () =>
      Effect.suspend(() => {
        failedChecks += 1;
        return Effect.fail(
          new HostOperationError({ operation: "peers", message: "Stop the other OpenDucktor." }),
        );
      });
    const checkAgain = async () => {
      const before = failedChecks;
      await waitFor(() => {
        h.service.workspacesChanged();
        return failedChecks > before + 1;
      });
    };
    await h.goTo("2027-01-04T08:00:00Z");
    await checkAgain();
    await checkAgain();
    expect(h.health).toEqual(["A Routine could not run. Stop the other OpenDucktor."]);
    // The Routine waits for no runner, so the page does not say so.
    expect((await h.run(h.service.list()))[0]!.waiting).toBeNull();

    await h.goTo("2027-01-04T09:00:00Z");
    await checkAgain();
    expect(await h.results(routine.id)).toEqual(["2027-01-04T08:00 missed check_failed"]);
    expect(h.problems.map(({ reason }) => reason.message)).toEqual([
      expect.stringContaining("Stop the other OpenDucktor."),
    ]);

    h.state.askPeers = () => Effect.void;
    await waitFor(async () => {
      h.service.workspacesChanged();
      return (await h.results(routine.id)).includes("2027-01-04T09:00 started");
    });
    await waitFor(() => h.health.at(-1) === null);
    expect(h.health).toHaveLength(2);
  });

  test("the alert of a check goes when its Routine is paused", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    await h.start();
    const routine = await h.create();
    h.state.askPeers = () =>
      Effect.fail(new HostOperationError({ operation: "peers", message: "No answer." }));
    await h.goTo("2027-01-04T08:00:00Z");
    await waitFor(() => h.health.length === 1);
    await h.run(h.service.setPaused({ ...h.ref(routine.id), paused: true }));
    await waitFor(() => h.health.at(-1) === null);
  });

  test("a start without a proof that the agent got the prompt fails and keeps its session", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    await h.start();
    const routine = await h.create();
    h.state.launch = ({ sessionId }) => h.saveSession(sessionId).pipe(Effect.as({ sessionId }));
    await h.goTo("2027-01-04T08:00:00Z");
    await waitFor(async () => (await h.results(routine.id)).some((run) => run.includes("failed")));
    const [run] = await h.run(h.service.listRuns(h.ref(routine.id)));
    expect(run).toMatchObject({
      reason: { code: "delivery_unconfirmed" },
      session: { id: h.launches[0]!.sessionId },
    });
  });
});

describe("Routine changes", () => {
  test("a pause skips the waiting run and removes the next due time", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    await h.start();
    const routine = await h.create();
    await h.disconnectRunner();
    await h.goTo("2027-01-04T08:00:00Z");
    await waitFor(async () => (await h.run(h.service.list()))[0]!.waiting !== null);
    const paused = await h.run(h.service.setPaused({ ...h.ref(routine.id), paused: true }));
    expect(paused).toMatchObject({ state: "paused", nextRunAt: null, waiting: null });
    expect(await h.results(routine.id)).toEqual(["2027-01-04T08:00 skipped routine_paused"]);

    await h.goTo("2027-01-06T09:00:00Z");
    await h.connectRunner();
    const resumed = await h.run(h.service.setPaused({ ...h.ref(routine.id), paused: false }));
    expect(resumed).toMatchObject({ state: "active", nextRunAt: "2027-01-07T08:00:00.000Z" });
    expect(await h.results(routine.id)).toHaveLength(1);
  });

  test("a new schedule skips the waiting run, and another setting keeps it", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    await h.start();
    const routine = await h.create();
    await h.disconnectRunner();
    await h.goTo("2027-01-04T08:00:00Z");
    await waitFor(async () => (await h.run(h.service.list()))[0]!.waiting !== null);
    const renamed = await h.run(
      h.service.update({ ...h.ref(routine.id), changes: { name: "Review" } }),
    );
    expect(renamed.waiting).not.toBeNull();
    const moved = await h.run(
      h.service.update({
        ...h.ref(routine.id),
        changes: { schedule: { kind: "daily", time: "09:00", timeZone: "UTC" } },
      }),
    );
    expect(moved).toMatchObject({ waiting: null, nextRunAt: "2027-01-04T09:00:00.000Z" });
    expect(await h.results(routine.id)).toEqual(["2027-01-04T08:00 skipped schedule_changed"]);
  });

  test("a one-time Routine is complete after its run, and a new date starts it again", async () => {
    const h = await createRoutineHarness("2027-01-04T21:59:59Z");
    await h.start();
    const routine = await h.create({ schedule: once("2027-01-04T22:00") });
    await h.goTo("2027-01-04T22:00:00Z");
    await waitFor(async () => (await h.results(routine.id)).includes("2027-01-04T22:00 started"));
    expect((await h.run(h.service.list()))[0]).toMatchObject({
      state: "completed",
      nextRunAt: null,
    });
    await expect(
      h.run(h.service.setPaused({ ...h.ref(routine.id), paused: false })),
    ).rejects.toMatchObject({ field: "schedule.localDateTime" });
    const changed = await h.run(
      h.service.update({
        ...h.ref(routine.id),
        changes: { schedule: once("2027-01-05T22:00") },
      }),
    );
    expect(changed).toMatchObject({ state: "active", nextRunAt: "2027-01-05T22:00:00.000Z" });
  });

  test("a closed workspace stops its Routines, and they continue after it opens again", async () => {
    const h = await createRoutineHarness("2027-01-04T07:00:00Z");
    await h.start();
    const daily = await h.create();
    const single = await h.create({ name: "Audit", schedule: once("2027-01-04T22:00") });
    await h.sql("update workspaces set closed = 1");
    h.service.workspacesChanged();
    await waitFor(async () =>
      (await h.run(h.store.listAll())).every(({ nextRunAt }) => nextRunAt === null),
    );
    expect(await h.run(h.service.list())).toEqual([]);
    await h.goTo("2027-01-06T09:00:00Z");
    await h.sql("update workspaces set closed = 0");
    h.service.workspacesChanged();
    await waitFor(async () =>
      (await h.run(h.service.list())).some(({ state }) => state === "paused"),
    );
    const states = Object.fromEntries(
      (await h.run(h.service.list())).map(({ id, state, nextRunAt }) => [id, [state, nextRunAt]]),
    );
    expect(states).toEqual({
      [daily.id]: ["active", "2027-01-07T08:00:00.000Z"],
      [single.id]: ["paused", null],
    });
    expect(h.launches).toEqual([]);
  });

  test.each([
    [{ schedule: once("2026-01-01T08:00") }, "schedule.localDateTime"],
    [{ customAgentRoleId: "gone" }, "customAgentRoleId"],
    [{ targetBranch: { remote: "origin", branch: "gone" } }, "targetBranch"],
    [{ targetBranch: { branch: "@{upstream}" } }, "targetBranch"],
    [{ runnerId: crypto.randomUUID() }, "runnerId"],
    [{ prompt: '<openducktor_context version="1">' }, "prompt"],
    [{ model: { runtimeKind: "claude", providerId: "claude", modelId: "gone" } as const }, "model"],
    [
      {
        model: {
          runtimeKind: "claude",
          providerId: "claude",
          modelId: "opus",
          variant: "max",
        } as const,
      },
      "model",
    ],
  ])("refuses %o on its field", async (overrides, field) => {
    const h = await createRoutineHarness("2027-01-04T07:00:00Z");
    await expect(h.create(overrides)).rejects.toMatchObject({ field });
    expect(await h.run(h.service.list())).toEqual([]);
  });

  test("a repeated create with the same ID keeps one Routine", async () => {
    const h = await createRoutineHarness("2027-01-04T07:00:00Z");
    const input = { workspaceId: h.workspaceId, settings: routineSettings() };
    const first = await h.run(h.service.create(input, "routine-1"));
    const second = await h.run(h.service.create(input, "routine-1"));
    expect(second).toEqual(first);
    expect(await h.run(h.service.list())).toHaveLength(1);
  });
});

describe("Run now", () => {
  test("starts a paused Routine at once and keeps its schedule", async () => {
    const h = await createRoutineHarness("2027-01-04T07:00:00Z");
    await h.start();
    const routine = await h.create();
    await h.run(h.service.setPaused({ ...h.ref(routine.id), paused: true }));
    const run = await h.run(h.service.runNow(h.ref(routine.id)));
    expect(run).toMatchObject({ trigger: "manual", dueAt: null });
    await waitFor(async () => (await h.results(routine.id)).includes("manual started"));
    expect((await h.run(h.service.list()))[0]!.state).toBe("paused");
  });

  test("does not start or save a run when the runner is offline or an earlier run works", async () => {
    const h = await createRoutineHarness("2027-01-04T07:00:00Z");
    await h.start();
    const routine = await h.create();
    await h.disconnectRunner();
    await expect(h.run(h.service.runNow(h.ref(routine.id)))).rejects.toThrow(
      "The runner Desk Mac is offline",
    );
    await h.connectRunner();
    await h.run(h.service.runNow(h.ref(routine.id)));
    await waitFor(async () => (await h.results(routine.id)).includes("manual started"));
    h.live.set(h.nativeId(h.launches[0]!.sessionId!), { activity: "running" });
    await expect(h.run(h.service.runNow(h.ref(routine.id)))).rejects.toThrow("earlier run");
    expect(await h.results(routine.id)).toEqual(["manual started"]);
    // A report for each check would push the alerts out of the replay buffer of the clients.
    expect(h.health).toEqual([]);
  });

  test("a delete during the start keeps the session and reports no failure", async () => {
    const h = await createRoutineHarness("2027-01-04T07:00:00Z");
    await h.start();
    const routine = await h.create({ sessionsToKeep: 1 });
    const launch = h.state.launch;
    const deleted = Deferred.makeUnsafe<void>();
    h.state.launch = (input) => Deferred.await(deleted).pipe(Effect.andThen(launch(input)));
    await h.run(h.service.runNow(h.ref(routine.id)));
    await waitFor(() => h.launches.length === 1);
    await h.run(h.service.delete(h.ref(routine.id)));
    const sessionId = h.launches[0]!.sessionId!;
    await h.run(Deferred.succeed(deleted, undefined));
    await waitFor(async () => {
      const session = h.sessions.get({ ...h.database.scope, sessionId });
      return (await h.run(Effect.result(session)))._tag === "Success";
    });
    await h.goTo("2027-01-04T07:05:00Z");
    expect(h.health).toEqual([]);
  });
});

describe("Routine cleanup", () => {
  const runHours = async (
    h: Awaited<ReturnType<typeof createRoutineHarness>>,
    routineId: string,
    hours: readonly string[],
  ) => {
    for (const hour of hours) {
      await h.goTo(`2027-01-04T${hour}:00:00Z`);
      await waitFor(async () =>
        (await h.results(routineId)).includes(`2027-01-04T${hour}:00 started`),
      );
    }
  };

  test("archives the sessions above the number, and a restored session stays", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    await h.start();
    const routine = await h.create({ schedule: hourly, sessionsToKeep: 1 });
    await runHours(h, routine.id, ["08", "09"]);
    const [first, second] = h.launches.map(({ sessionId }) => sessionId!);
    await waitFor(() => h.archived.length === 1);
    expect(h.archived).toEqual([first!]);
    await h.run(h.sessions.restore({ ...h.database.scope, sessionId: first! }));
    await runHours(h, routine.id, ["10"]);
    await waitFor(() => h.archived.length === 2);
    expect(h.archived).toEqual([first!, second!]);
  });

  test("leaves a snoozed session, and shows a failure until a later cleanup succeeds", async () => {
    const h = await createRoutineHarness("2027-01-04T07:59:59Z");
    await h.start();
    const routine = await h.create({ schedule: hourly, sessionsToKeep: 1 });
    await runHours(h, routine.id, ["08"]);
    const first = h.launches[0]!.sessionId!;
    h.snoozed.add(first);
    await runHours(h, routine.id, ["09"]);
    h.snoozed.delete(first);
    const cleanupFailure = async () => (await h.run(h.service.list()))[0]!.cleanupFailure;
    h.state.archive = () =>
      Effect.fail(new HostOperationError({ operation: "archive", message: "Git is busy." }));
    await runHours(h, routine.id, ["10"]);
    await waitFor(async () => (await cleanupFailure()) !== null);
    expect(await cleanupFailure()).toBe("Git is busy.");
    expect(h.archived).toEqual([]);
    h.state.archive = () => Effect.succeed(true);
    await runHours(h, routine.id, ["11"]);
    await waitFor(async () => (await cleanupFailure()) === null);
    expect(h.archived).toContain(first);
    expect(h.archived).toHaveLength(3);
  });
});
