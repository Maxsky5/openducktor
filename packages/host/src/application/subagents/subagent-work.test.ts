import { expect, test } from "bun:test";
import type { AgentSessionLiveRef } from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { Deferred, Effect } from "effect";
import { runners } from "../../adapters/sqlite/sqlite-host-settings-schema";
import { workspaceSessions } from "../../adapters/sqlite/sqlite-workspace-session-schema";
import {
  runOnTestRunner,
  createTestRunnerConnection,
  serviceOnTestRunner,
} from "../../test-support/test-runner";
import { request, setupSubagentTests } from "./test-support/coordinator";

const fixture = setupSubagentTests();
type Fixture = Awaited<ReturnType<typeof fixture>>;

const launch = async (h: Fixture, clientRequestId: string, from = h.caller) => {
  const reply = await h.start({ ...request, clientRequestId }, from);
  if (reply.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  return reply.subagentId;
};
const lastState = (h: Fixture, parent: AgentSessionLiveRef = h.parent) =>
  h.works.findLast((work) => work.parent.externalSessionId === parent.externalSessionId)?.state;

test("a parent waits until it read the result of each subagent", async () => {
  const h = await fixture();
  const first = await launch(h, "first");
  const second = await launch(h, "second");
  expect(h.works.at(-1)).toMatchObject({
    subagent: { externalSessionId: `${second}-native` },
    state: "working",
  });
  await h.end(h.child(first), "First");
  await h.flush();
  expect(lastState(h)).toBe("working");
  h.works.length = 0;
  await h.end(h.child(second), "Second");
  // The result has to start a parent turn before the parent can notify.
  expect(h.works.map(({ state }) => state)).not.toContain("settled");
  await h.flush();
  expect(lastState(h)).toBe("settled");
});

test("a subagent that waits for a permission leaves its ancestors with nothing to wait for", async () => {
  const h = await fixture();
  const child = await launch(h, "child");
  const nested = await launch(h, "nested", h.childCaller(child));
  await h.end(h.child(child), "I wait for the nested result.");
  expect(lastState(h)).toBe("working");
  const approval = {
    requestId: "approval",
    requestType: "command_execution" as const,
    title: "Run",
  };
  h.snapshot(h.child(nested)).pendingApprovals = [approval];
  h.upsert(h.child(nested));
  expect(lastState(h)).toBe("settled");
  h.snapshot(h.child(nested)).pendingApprovals = [];
  h.upsert(h.child(nested));
  expect(lastState(h)).toBe("working");
});

test("a result with an unknown delivery leaves the parent with nothing to wait for", async () => {
  const h = await fixture();
  h.control.noticeUnknown = true;
  const child = await launch(h, "child");
  await h.end(h.child(child), "Result");
  await h.flush();
  expect(lastState(h)).toBe("settled");
});

test("a stopped parent never settles from the subagents that stop with it", async () => {
  const h = await fixture();
  await launch(h, "child");
  h.works.length = 0;
  await Effect.runPromise(
    h.host.withDescendants(h.parent, (onValidated) =>
      onValidated(h.parent).pipe(Effect.andThen(h.deps.stopNative(h.parent))),
    ),
  );
  expect(new Set(h.works.map(({ state }) => state))).toEqual(new Set(["stopped"]));
});

test.each(["commit", "rollback"])(
  "a held result goes once to the owner after %s",
  async (decision) => {
    const h = await fixture();
    const id = await launch(h, "child");
    const child = h.child(id);
    h.control.paused = true;
    expect(h.host.hasTransferWork(h.parent)).toBe(true);
    await h.end(child, "Finished during transfer");
    await h.flush();
    expect(h.notices).toHaveLength(0);
    expect(h.host.hasWork(h.parent)).toBe(true);
    expect(h.host.hasTransferWork(h.parent)).toBe(false);
    let parent = h.parent;
    if (decision === "commit") {
      const runnerId = crypto.randomUUID();
      h.control.targetRunnerId = runnerId;
      const target = (ref: AgentSessionLiveRef) => ({
        ...ref,
        runnerId,
        runtimeProfileId: "team",
        workingDirectory: "/new",
      });
      parent = target(h.parent);
      h.host.moveSessions(
        new Map([
          [agentSessionRefKey(h.parent), parent],
          [agentSessionRefKey(child), target(child)],
        ]),
      );
      expect(h.host.hasWork(h.parent)).toBe(false);
    }
    h.control.paused = false;
    h.control.rpcFirst = true;
    h.control.beforeNotice = () => expect(h.host.hasTransferWork(parent)).toBe(true);
    h.host.releaseNotices(parent);
    h.host.releaseNotices(parent);
    await h.flush();
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toMatchObject(parent);
    expect(h.host.hasWork(parent)).toBe(false);
  },
);

test.each(["commit", "rollback"])(
  "a parent gets one receipt before a held delegation starts after %s",
  async (decision) => {
    const h = await fixture();
    const commit = decision === "commit";
    const runnerId = commit ? crypto.randomUUID() : h.parent.runnerId;
    const target = commit
      ? { ...h.parent, runnerId, workingDirectory: "/new", runtimeProfileId: "moved-parent" }
      : h.parent;
    const done = Deferred.makeUnsafe<void>();
    const reserved: string[] = [];
    const reserve = (id: string) => {
      reserved.push(id);
      return Effect.succeed({
        wait: Deferred.await(done).pipe(
          Effect.as({
            runnerId,
            transfer: commit
              ? {
                  workingDirectory: target.workingDirectory,
                  choices: [
                    {
                      kind: "claude" as const,
                      sourceProfileId: "team",
                      sourceName: "Team",
                      usable: [],
                      selectedId: "moved-child",
                    },
                  ],
                }
              : undefined,
          }),
        ),
        release: Effect.void,
      });
    };
    h.snapshot(h.parent).activity = "running";
    const start = () =>
      runOnTestRunner(h.host.start(h.caller, { ...request, mode: "wait" }, reserve));
    const reply = await start();
    if (reply.returned !== "started") throw new Error("Missing launch receipt");
    const { runId, subagentId } = reply;
    expect(await start()).toMatchObject({
      returned: "replayed",
      run: { runId, subagentId, status: "starting" },
    });
    expect(reserved).toEqual([runId]);
    expect(h.host.hasTransferWork(h.parent)).toBe(false);
    expect(h.launches).toHaveLength(0);
    h.snapshot(h.parent).activity = "idle";
    if (commit) {
      await Effect.runPromise(
        h.db.withHostDatabase("move", (session) =>
          Effect.gen(function* () {
            yield* session.execute(
              (db) =>
                db.insert(runners).values({ runnerId, kind: "remote", displayName: "Target" }),
              "target",
            );
            yield* session.execute(
              (db) =>
                db.update(workspaceSessions).set({
                  runnerId,
                  workingDirectory: target.workingDirectory,
                  runtimeProfileId: target.runtimeProfileId,
                }),
              "move",
            );
          }),
        ),
      );
      h.control.targetRunnerId = runnerId;
      h.snapshot(h.parent).ref = target;
      h.host.moveSessions(new Map([[agentSessionRefKey(h.parent), target]]));
    }
    await Effect.runPromise(Deferred.succeed(done, undefined));
    await h.flush();
    expect(h.launches).toHaveLength(1);
    expect(h.launches[0]).toMatchObject({
      runnerId,
      runtimeProfileId: commit ? "moved-child" : "team",
      delegation: { parent: target },
    });
    expect(h.sent.map((s) => s.submissionId)).toEqual([runId]);
    const tools = serviceOnTestRunner(h.host.tools, createTestRunnerConnection(runnerId));
    const caller = {
      ...h.caller,
      owner: { ...h.caller.owner, runtimeProfileId: target.runtimeProfileId! },
    };
    expect(await Effect.runPromise(tools.odt_start_subagent(caller, request))).toMatchObject({
      returned: "replayed",
      run: { runId, subagentId },
    });
    expect(h.launches).toHaveLength(1);
  },
);

test("an unmapped held delegation reports failure to its parent without starting native work", async () => {
  const h = await fixture();
  const reply = await runOnTestRunner(
    h.host.start(h.caller, request, () =>
      Effect.succeed({
        wait: Effect.succeed({
          runnerId: h.parent.runnerId,
          transfer: { workingDirectory: h.parent.workingDirectory, choices: [] },
        }),
        release: Effect.void,
      }),
    ),
  );
  if (reply.returned !== "started") throw new Error("Missing launch receipt");
  await h.flush();
  expect(h.launches).toHaveLength(0);
  expect(h.notices).toHaveLength(1);
  expect(await h.get(reply.subagentId)).toMatchObject({
    status: "failed",
    delivery: "delivered",
    problem: { reason: expect.stringContaining("team") },
  });
});
