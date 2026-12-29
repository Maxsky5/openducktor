import { expect, test } from "bun:test";
import { Effect, Deferred } from "effect";
import { createSqliteSessionMessageQueueStore } from "../../adapters/sqlite/sqlite-session-message-queue-store";
import { requireHandoffSourceReady } from "../agent-sessions/runtime-handoff-readiness";
import { createSubagentCoordinator } from "./subagent-coordinator";
import {
  recoverWithTurnReads,
  setupSubagentTests,
  transcript,
  request,
} from "./test-support/coordinator";
import { runOnTestRunner } from "../../test-support/test-runner";

const fixture = setupSubagentTests();
const run = runOnTestRunner;

test("Stop from an active child view waits for confirmation from the native session", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const child = h.child(first.subagentId);
  h.snapshot(child).activity = "running";
  await expect(run(h.host.withDescendants(child, (validate) => validate(child)))).rejects.toThrow(
    first.subagentId,
  );
  expect((await h.get(first.subagentId)).status).toBe("unconfirmed");
  await h.flush();
  expect(h.notices).toHaveLength(0);
});

test("stopping one session cancels its descendants and queues, and preserves siblings", async () => {
  const h = await fixture();
  const first = await h.start(),
    second = await h.start({ ...request, clientRequestId: "second" });
  if (first.returned !== "started" || second.returned !== "started")
    throw new Error("Missing admission");
  await h.flush();
  const nested = await h.start(request, h.childCaller(first.subagentId));
  if (nested.returned !== "started") throw new Error("Missing nested admission");
  await h.flush();
  const ids = [first.subagentId + "-native", nested.subagentId + "-native"].sort();
  await run(h.host.tools.odt_stop_subagent(h.caller, { subagentId: first.subagentId }));
  await h.flush();
  expect(h.stopped.sort()).toEqual(ids);
  expect(h.cleared.sort()).toEqual(ids);
  const cancelled = h.published.flatMap((event) =>
    event.type === "subagent_run_changed" && event.run.status === "cancelled"
      ? [event.run.subagentId]
      : [],
  );
  expect([...new Set(cancelled)]).toEqual([nested.subagentId, first.subagentId]);
  expect((await h.get(first.subagentId)).status).toBe("cancelled");
  expect((await h.get(second.subagentId)).status).toBe("active");
  expect(h.notices).toHaveLength(1);
  expect(h.notices[0]!.externalSessionId).toBe("parent");
  expect(JSON.stringify(h.notices)).toContain("cancelled");
});

test.each(["tool", "view"])(
  "a failed descendant stop leaves its parent unconfirmed from the %s",
  async (mode) => {
    const h = await fixture();
    const first = await h.start();
    if (first.returned !== "started") throw new Error("Missing admission");
    await h.flush();
    const nested = await h.start(request, h.childCaller(first.subagentId));
    if (nested.returned !== "started") throw new Error("Missing nested admission");
    await h.flush();
    const root = h.child(first.subagentId);
    h.control.keepRunning = true;
    h.snapshot(h.child(nested.subagentId)).activity = "running";
    const stop = () =>
      mode === "tool"
        ? run(h.host.stop({ ...h.scope, subagentId: first.subagentId }))
        : run(h.host.withDescendants(root, (validate) => validate(root)));
    await expect(stop()).rejects.toThrow(nested.subagentId);
    await h.flush();
    const status = await h.get(first.subagentId);
    expect(status.status).toBe("unconfirmed");
    expect(status.problem?.reason).toContain(nested.subagentId);
    expect(h.notices).toHaveLength(0);
    h.control.keepRunning = false;
    await stop();
    await h.flush();
    expect((await h.get(first.subagentId)).status).toBe("cancelled");
    expect(h.notices).toHaveLength(1);
  },
);

test("a late first receipt cannot resume a stopped child, a deliberate follow-up can", async () => {
  const h = await fixture();
  h.control.unknown = true;
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const child = h.sent[0]!;
  await run(h.host.stop({ ...h.scope, subagentId: first.subagentId }));
  const late = await run(h.accept(child));
  h.host.observe([transcript({ ...late, sessionRef: child })]);
  await h.flush();
  expect(h.host.stopped(child)).toBe(true);
  expect(await h.get(first.subagentId)).toMatchObject({ runId: first.runId, status: "cancelled" });
  h.host.onInputIssued(child, "message");
  const next = await run(h.accept({ ...child, submissionId: "fresh" }));
  h.host.observe([transcript({ ...next, sessionRef: child })]);
  await h.flush();
  expect(h.host.stopped(child)).toBe(false);
  expect((await h.get(first.subagentId)).runId).not.toBe(first.runId);
  expect(h.notices).toHaveLength(1);
});

test("startup pauses only delegated queues even when the workspace is closed", async () => {
  const h = await fixture();
  await h.start();
  await h.flush();
  const child = h.sent[0]!;
  const store = createSqliteSessionMessageQueueStore({
    withHostDatabase: h.db.withHostDatabase,
    withDatabase: h.db.contextProvider,
  });
  for (const target of [child, { ...h.parent, sessionScope: child.sessionScope }]) {
    const entry = {
      submissionId: target.externalSessionId,
      queuedAt: "2026-03-01T00:00:00.000Z",
      parts: child.parts,
      state: "queued" as const,
      error: null,
      unknownMessageId: null,
    };
    await run(
      store.write({
        target,
        before: { entries: [], pause: null },
        after: { entries: [entry], pause: null },
      }),
    );
  }
  const closed = createSqliteSessionMessageQueueStore({
    withHostDatabase: h.db.withHostDatabase,
    withDatabase: () => Effect.die("Workspace closed"),
  });
  const queues = await run(closed.loadAndRecoverAll());
  expect(
    queues.find((q) => q.target.externalSessionId === h.parent.externalSessionId)?.pause,
  ).toBeNull();
  const recovered = queues.find((q) => q.target.externalSessionId === child.externalSessionId)!;
  expect(recovered.pause).toEqual({ cause: "stopped" });
  expect(recovered.entries).toHaveLength(1);
  // A resume after reopen checks that recovery saved the pause it reports.
  await run(
    store.write({
      target: child,
      before: { entries: recovered.entries, pause: recovered.pause },
      after: { entries: recovered.entries, pause: null },
    }),
  );
});

test("preparing a nested follow-up links all ancestors for handoff checks and Stop", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const second = await h.start(request, h.childCaller(first.subagentId));
  if (second.returned !== "started") throw new Error("Missing nested admission");
  await h.flush();
  const nested = h.child(second.subagentId);
  const { recovered, expectTurnReads } = recoverWithTurnReads(h.deps);
  await run(recovered.prepareSubagent(nested));
  expectTurnReads(h.parent, h.child(first.subagentId), nested);
  expect((await run(recovered.family(h.parent))).map((ref) => ref.externalSessionId)).toEqual([
    "parent",
    h.child(first.subagentId).externalSessionId,
    nested.externalSessionId,
  ]);
  await run(recovered.withDescendants(h.parent, (validate) => validate(h.parent)));
  await h.flush();
  expect(h.cleared).toContain(nested.externalSessionId);
  expect(h.notices).toHaveLength(0);
});

test.each(["parent", "child", "tool", "cleanup"] as const)(
  "a cold %s stop reaches scheduled work and queues two levels down",
  async (operation) => {
    const h = await fixture();
    const first = await h.start();
    if (first.returned !== "started") throw new Error("Missing admission");
    await h.flush();
    const second = await h.start(request, h.childCaller(first.subagentId));
    if (second.returned !== "started") throw new Error("Missing nested admission");
    await h.flush();
    const child = h.sent[0]!,
      grandchild = h.sent[1]!;
    const { recovered, expectTurnReads } = recoverWithTurnReads(h.deps);
    h.scheduled.add(grandchild.externalSessionId);
    if (operation === "parent") {
      await run(recovered.withDescendants(h.parent, (validate) => validate(h.parent)));
    } else if (operation === "child") {
      await run(recovered.stop({ ...h.scope, subagentId: first.subagentId }));
    } else if (operation === "tool") {
      await run(recovered.tools.odt_stop_subagent(h.caller, first));
    } else {
      await run(
        recovered.withOwnerCleanup(
          [h.parent, child, grandchild],
          Effect.sync(() => h.scheduled.clear()),
        ),
      );
    }
    await h.flush();
    expectTurnReads(h.parent, child, grandchild);
    expect(h.cleared.sort()).toEqual(
      [child.externalSessionId, grandchild.externalSessionId].sort(),
    );
    expect(h.scheduled.size).toBe(0);
    expect(h.notices).toHaveLength(0);
  },
);

test("handoff checks the saved family across harnesses and its live native children", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const child = h.sent[0]!;
  await h.end(child, "Finished");
  await h.flush();
  const managed = h.snapshot(child);
  const native = h.snapshot({ ...child, externalSessionId: "native" });
  native.parentExternalSessionId = child.externalSessionId;
  const unrelated = h.snapshot({ ...h.parent, externalSessionId: "other" });
  unrelated.activity = "running";
  const checked: string[] = [];
  const ready = () =>
    run(
      requireHandoffSourceReady(
        { ...h.parent, sessionScope: child.sessionScope },
        {
          subagents: createSubagentCoordinator(h.deps),
          runtime: {
            read: h.deps.live.read,
            list: () => Effect.succeed([unrelated, native, managed]),
          },
          ensureNoScheduledWork: (refs) =>
            Effect.sync(() => {
              checked.push(...refs.map(({ externalSessionId }) => externalSessionId));
            }),
        },
      ),
    );
  managed.backgroundTasks = [
    { kind: "command", taskId: "x", title: "Test", stop: { allowed: true } },
  ];
  await expect(ready()).rejects.toThrow("child agents");
  delete managed.backgroundTasks;
  managed.goal = { objective: "Check", status: "active" };
  await expect(ready()).rejects.toThrow("goal");
  delete managed.goal;
  native.pendingQuestions = [
    { requestId: "one", questions: [{ header: "Code", question: "OK?", options: [] }] },
  ];
  await expect(ready()).rejects.toThrow("questions");
  native.pendingQuestions = [];
  await ready();
  expect(checked).toEqual(["parent", child.externalSessionId, "native"]);
});

test("parent Stop ends background work and scheduled resumes after the foreground results", async () => {
  const h = await fixture();
  const first = await h.start(),
    second = await h.start({ ...request, clientRequestId: "later" });
  if (first.returned !== "started" || second.returned !== "started")
    throw new Error("Missing admission");
  await h.flush();
  const background = h.child(first.subagentId),
    scheduled = h.child(second.subagentId);
  h.snapshot(background).backgroundTasks = [
    { kind: "command", title: "Typecheck", taskId: "check", stop: { allowed: true } },
  ];
  h.scheduled.add(scheduled.externalSessionId);
  await h.end(background, "Completed");
  await h.end(scheduled, "No more work");
  await h.flush();
  await run(h.host.withDescendants(h.parent, (validate) => validate(h.parent)));
  expect(h.stopped.sort()).toEqual(
    [background.externalSessionId, scheduled.externalSessionId].sort(),
  );
  expect(h.scheduled.size).toBe(0);
  expect(await h.get(first.subagentId)).toMatchObject({
    status: "succeeded",
    preview: "Completed",
  });
});

test("removing one workspace clears its live cards and unsettled receipts only", async () => {
  const h = await fixture();
  h.control.noticeUnknown = true;
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  await h.end(h.child(first.subagentId), "Saved reply");
  await h.flush();
  const id = h.notices[0]!.submissionId!;
  h.host.evict({ workspaceId: "unrelated" });
  h.host.evict({ workspaceId: h.scope.workspaceId, taskId: "another" });
  expect(h.host.listRuns(h.scope)).toHaveLength(1);
  expect(h.host.ownsNotice(h.parent, id)).toBe(true);
  h.host.evict(h.scope);
  expect(h.host.listRuns(h.scope)).toHaveLength(0);
  expect(h.host.ownsNotice(h.parent, id)).toBe(false);
  expect((await run(h.host.family(h.parent))).length).toBe(2);
  expect(h.host.listRuns(h.scope)).toEqual([]);
});

test("a removed runner takes its live cards and unsettled receipts with it", async () => {
  const h = await fixture();
  h.control.noticeUnknown = true;
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  await h.end(h.child(first.subagentId), "Saved reply");
  await h.flush();
  const id = h.notices[0]!.submissionId!;
  h.host.evict({ runnerId: crypto.randomUUID() });
  expect(h.host.listRuns(h.scope)).toHaveLength(1);
  h.host.evict({ runnerId: h.scope.runnerId });
  expect(h.host.listRuns(h.scope)).toHaveLength(0);
  expect(h.host.ownsNotice(h.parent, id)).toBe(false);
});

test("a failed stop identifies the session and leaves the wait unconfirmed until a deliberate stop", async () => {
  const h = await fixture();
  const waiting = h.start({ ...request, mode: "wait" });
  await run(Deferred.await(h.firstSend));
  await h.flush();
  const ref = h.sent[0]!;
  const id = h.host.listRuns(h.scope)[0]!.run.subagentId;
  h.snapshot(ref).activity = "running";
  h.control.keepRunning = true;
  await expect(run(h.host.stop({ ...h.scope, subagentId: id }))).rejects.toThrow(id);
  expect(await waiting).toMatchObject({ returned: "uncertain", run: { status: "unconfirmed" } });
  h.control.keepRunning = false;
  await run(h.host.stop({ ...h.scope, subagentId: id }));
  await h.flush();
  expect((await h.get(id)).status).toBe("cancelled");
  expect(h.notices).toHaveLength(1);
});

test("a late turn interruption cannot confirm a stop with a live approval", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const child = h.child(first.subagentId);
  const state = h.snapshot(child);
  state.activity = "waiting_for_permission";
  state.pendingApprovals = [
    { requestId: "permit", requestType: "runtime_tool", title: "Read a file" },
  ];
  h.upsert(child);
  h.control.keepRunning = true;
  const stop = () => run(h.host.stop({ ...h.scope, subagentId: first.subagentId }));
  await expect(stop()).rejects.toThrow("pending input");
  await h.end(child, "", undefined, undefined, "interrupted");
  await h.flush();
  expect(await h.get(first.subagentId)).toMatchObject({
    status: "unconfirmed",
    pendingInput: [{ kind: "approval", blocking: true, parentCanAnswer: false }],
  });
  expect(h.notices).toHaveLength(0);

  h.control.keepRunning = false;
  await stop();
  await h.flush();
  expect((await h.get(first.subagentId)).status).toBe("cancelled");
  expect(h.notices).toHaveLength(1);
});

test("work that ends after a failed parent stop cannot wake the stopped parent", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const ref = h.sent[0]!;
  h.snapshot(ref).activity = "running";
  h.control.keepRunning = true;
  await expect(
    run(h.host.withDescendants(h.parent, (validate) => validate(h.parent))),
  ).rejects.toThrow(first.subagentId);
  await h.end(ref, "Late");
  await h.flush();
  expect(await h.get(first.subagentId)).toMatchObject({
    status: "succeeded",
    delivery: "suppressed",
  });
  expect(h.notices).toHaveLength(0);
});

test("Stop from the new child view revokes a first send still in preparation and joins its launch", async () => {
  const h = await fixture();
  const preparing = Deferred.makeUnsafe<void>(),
    released = Deferred.makeUnsafe<void>();
  h.control.beforeSend = Deferred.succeed(preparing, undefined).pipe(
    Effect.andThen(Deferred.await(released)),
  );
  h.control.revoke = () => Deferred.doneUnsafe(released, Effect.void);
  const started = await h.start();
  if (started.returned !== "started") throw new Error("Missing admission");
  await run(Deferred.await(preparing));
  const child = h.child(started.subagentId);
  await run(
    h.host
      .withDescendants(child, () => Effect.die("Duplicate Stop"))
      .pipe(Effect.timeout("1 second")),
  );
  expect(h.sent).toEqual([]);
  expect(h.stopped).toEqual([child.externalSessionId]);
  await h.flush();
  expect(await h.get(started.subagentId)).toMatchObject({
    status: "cancelled",
    delivery: "delivered",
  });
});

test("parent stop joins a late native launch and suppresses queued wake-ups", async () => {
  const h = await fixture();
  h.control.paused = true;
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  await h.end(h.child(first.subagentId), "Already complete");
  await h.flush();
  const entered = Deferred.makeUnsafe<void>(),
    release = Deferred.makeUnsafe<void>();
  h.control.beforeStart = Deferred.succeed(entered, undefined).pipe(
    Effect.andThen(Deferred.await(release)),
  );
  const late = await h.start({ ...request, clientRequestId: "late" });
  if (late.returned !== "started") throw new Error("Missing admission");
  await run(Deferred.await(entered));
  const blocking = Deferred.makeUnsafe<void>();
  const stop = run(
    h.host.withDescendants(h.parent, (validate) =>
      Deferred.succeed(blocking, undefined).pipe(Effect.andThen(() => validate(h.parent))),
    ),
  );
  await run(Deferred.await(blocking));
  expect(h.host.stopped(h.parent)).toBe(true);
  await run(Deferred.succeed(release, undefined));
  await stop;
  await h.flush();
  expect(h.sent).toHaveLength(1);
  expect(h.stopped).toContain(late.subagentId + "-native");
  expect((await h.get(late.subagentId)).status).toBe("cancelled");
  expect((await h.get(first.subagentId)).delivery).toBe("suppressed");
  h.control.paused = false;
  h.upsert(h.parent);
  await h.flush();
  expect(h.notices).toHaveLength(0);
});

test("Stop reports a failed native cleanup before a link exists and can be requested again", async () => {
  const h = await fixture();
  const entered = Deferred.makeUnsafe<void>(),
    release = Deferred.makeUnsafe<void>();
  h.control.beforeStart = Deferred.succeed(entered, undefined).pipe(
    Effect.andThen(Deferred.await(release)),
  );
  const late = await h.start();
  if (late.returned !== "started") throw new Error("Missing admission");
  await run(Deferred.await(entered));
  h.control.stopError = "Native stop failed";
  h.control.revoke = () => Deferred.doneUnsafe(release, Effect.void);
  const stop = () => run(h.host.stop({ ...h.scope, subagentId: late.subagentId }));
  await expect(stop()).rejects.toThrow("Native stop failed");
  await h.flush();
  expect(h.sent).toEqual([]);
  expect(h.stopped).toEqual([late.subagentId + "-native"]);
  expect(await h.get(late.subagentId)).toMatchObject({ status: "unconfirmed" });
  delete h.control.stopError;
  await stop();
  await h.flush();
  expect(h.stopped).toHaveLength(2);
  expect(await h.get(late.subagentId)).toMatchObject({ status: "cancelled" });
});

test("owner cleanup reports the release error on each unconfirmed run", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const release = Effect.fail(new Error("Cannot release the native session."));
  await expect(
    run(h.host.withOwnerCleanup([h.parent, h.child(first.subagentId)], release)),
  ).rejects.toThrow("Cannot release the native session.");
  expect(await h.get(first.subagentId)).toMatchObject({
    status: "unconfirmed",
    problem: { reason: "Cannot release the native session." },
  });
});

test("owner cleanup cancels a launch waiting for the same lock and suppresses active child results", async () => {
  const h = await fixture();
  const first = await h.start();
  if (first.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const entered = Deferred.makeUnsafe<void>();
  h.control.ownerGate = Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never));
  const pending = await h.start({ ...request, clientRequestId: "queued" });
  if (pending.returned !== "started") throw new Error("Missing admission");
  await run(Deferred.await(entered));
  const member = h.child(first.subagentId);
  const stopped = await run(
    h.host
      .withOwnerCleanup(
        [h.parent, member],
        Effect.sync(() => {
          expect(h.host.stopped(h.parent)).toBe(true);
          expect(h.cleared).toEqual([member.externalSessionId]);
          return [member.externalSessionId];
        }),
      )
      .pipe(Effect.timeout("1 second")),
  );
  expect(stopped).toEqual([member.externalSessionId]);
  await h.flush();
  expect(h.stopped).toEqual([]);
  expect(h.launches).toHaveLength(1);
  for (const id of [first.subagentId, pending.subagentId])
    expect(await h.get(id)).toMatchObject({ status: "cancelled", delivery: "suppressed" });
  expect(h.notices).toEqual([]);
});
