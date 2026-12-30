import { expect, test } from "bun:test";
import type { AgentSessionLiveRef } from "@openducktor/contracts";
import { Effect } from "effect";
import { request, setupSubagentTests, transcript } from "./test-support/coordinator";

const fixture = setupSubagentTests();
type Fixture = Awaited<ReturnType<typeof fixture>>;
const run = Effect.runPromise;

async function delegate(
  h: Fixture,
  from = h.caller,
  model:
    | typeof request.model
    | { runtimeKind: "codex"; providerId: string; modelId: string; effort: null } = request.model,
) {
  const reply = await h.start({ ...request, clientRequestId: crypto.randomUUID(), model }, from);
  if (reply.returned !== "started") throw new Error("Missing admission");
  await h.flush();
  const child = h.child(reply.subagentId);
  return { id: reply.subagentId, child, caller: h.childCaller(reply.subagentId) };
}
const releasedIds = (h: Fixture) => [...h.released].sort();
/** The next prompt of a subagent, as its follow-up reaches the runtime. */
const prompt = async (h: Fixture, ref: AgentSessionLiveRef) => {
  h.released.delete(ref.externalSessionId);
  const accepted = await run(
    h.accept({
      ...ref,
      sessionScope: { kind: "repository", workspaceId: ref.workspaceId },
      delivery: "new_turn",
      submissionId: crypto.randomUUID(),
      parts: [{ kind: "text", text: "Follow-up" }],
    }),
  );
  h.host.observe([transcript({ ...accepted, sessionRef: ref })]);
};

test("a subagent leaves its runtime once the parent read the result of each run", async () => {
  const h = await fixture();
  const { id, child } = await delegate(h);
  h.control.inbox = "result";
  await h.end(child, "First");
  await h.flush();
  expect((await h.get(id)).delivery).toBe("inbox");
  expect(releasedIds(h)).toEqual([]);

  const read = await run(h.accept(h.notices[0]!));
  h.host.observe([transcript({ ...read, sessionRef: h.parent })]);
  await h.flush();
  expect(releasedIds(h)).toEqual([child.externalSessionId]);
  expect(await h.get(id)).toMatchObject({ status: "succeeded", preview: "First" });

  // The same run does not close a session that is open again.
  await run(h.host.queues.reopen(child));
  expect(releasedIds(h)).toEqual([]);
  h.upsert(child);
  await h.flush();
  expect(releasedIds(h)).toEqual([]);

  delete h.control.inbox;
  await prompt(h, child);
  await h.flush();
  expect(releasedIds(h)).toEqual([]);
  await h.end(child, "Second");
  await h.flush();
  expect(releasedIds(h)).toEqual([child.externalSessionId]);
});

const task = { kind: "command", title: "Tests", taskId: "x", stop: { allowed: true } } as const;
test.each<[string, (h: Fixture, child: AgentSessionLiveRef) => () => void]>([
  [
    "background work",
    (h, child) => {
      h.snapshot(child).backgroundTasks = [task];
      return () => {
        delete h.snapshot(child).backgroundTasks;
        h.upsert(child);
      };
    },
  ],
  [
    "a pending approval",
    (h, child) => {
      h.snapshot(child).pendingApprovals = [
        { requestId: "run", requestType: "command_execution", title: "Run it" },
      ];
      return () => {
        h.snapshot(child).pendingApprovals = [];
        h.upsert(child);
      };
    },
  ],
  [
    "a planned resume after a usage limit",
    (h, child) => {
      h.scheduled.add(child.externalSessionId);
      return () => {
        h.scheduled.clear();
        h.host.observe([{ type: "usage_limit_auto_resume_updated", ref: child, autoResume: null }]);
      };
    },
  ],
  [
    "a queued message",
    (h, child) => {
      h.queued.push(child);
      return () => {
        h.queued.length = 0;
        h.host.queues.queueChanged(child, false);
      };
    },
  ],
])("%s keeps a finished subagent attached until it is gone", async (_, block) => {
  const h = await fixture();
  const { id, child } = await delegate(h);
  const unblock = block(h, child);
  await h.end(child, "Result");
  await h.flush();
  expect((await h.get(id)).delivery).toBe("delivered");
  expect(releasedIds(h)).toEqual([]);
  unblock();
  await h.flush();
  expect(releasedIds(h)).toEqual([child.externalSessionId]);
});

test("work that starts while the release waits for the session keeps it attached", async () => {
  const h = await fixture();
  const { child } = await delegate(h);
  h.control.beforeRelease = Effect.promise(async () => {
    delete h.control.beforeRelease;
    await prompt(h, child);
  });
  await h.end(child, "Result");
  await h.flush();
  expect(releasedIds(h)).toEqual([]);
});

test("a Stop of the parent releases a finished subagent whose result still waits", async () => {
  const h = await fixture();
  const { id, child } = await delegate(h);
  h.snapshot(h.parent).pendingQuestions = [
    { requestId: "one", questions: [{ header: "Code", question: "OK?", options: [] }] },
  ];
  await h.end(child, "Result");
  await h.flush();
  expect((await h.get(id)).delivery).toBe("pending");
  await run(h.host.withDescendants(h.parent, (validate) => validate(h.parent)));
  await h.flush();
  expect((await h.get(id)).delivery).toBe("suppressed");
  expect(releasedIds(h)).toEqual([child.externalSessionId]);
});

test("an archive that already closed a finished subagent starts no release", async () => {
  const h = await fixture();
  const { id, child } = await delegate(h);
  h.control.beforeRelease = Effect.die("Unexpected release");
  await run(
    h.host.withOwnerCleanup(
      [h.parent, child],
      Effect.sync(() => h.released.add(child.externalSessionId)),
    ),
  );
  await h.flush();
  expect((await h.get(id)).status).toBe("cancelled");
});

test("a change during a check starts the next check", async () => {
  const h = await fixture();
  const { child } = await delegate(h);
  h.snapshot(child).backgroundTasks = [task];
  h.control.afterRelease = () => {
    delete h.control.afterRelease;
    delete h.snapshot(child).backgroundTasks;
    h.upsert(child);
  };
  await h.end(child, "Result");
  await h.flush();
  expect(releasedIds(h)).toEqual([child.externalSessionId]);
});

test("a finished subagent stays attached while the user continues its own subagent", async () => {
  const h = await fixture();
  const outer = await delegate(h);
  const inner = await delegate(h, outer.caller);
  await h.end(inner.child, "Nested");
  await h.flush();
  h.snapshot(outer.child).backgroundTasks = [task];
  await h.end(outer.child, "Combined");
  await prompt(h, inner.child);
  delete h.snapshot(outer.child).backgroundTasks;
  h.upsert(outer.child);
  await h.flush();
  expect(releasedIds(h)).toEqual([]);
});

test("a nested subagent keeps its parent attached, and its later result reopens it", async () => {
  const h = await fixture();
  const outer = await delegate(h);
  const inner = await delegate(h, outer.caller);
  await h.end(outer.child, "Waiting");
  await h.flush();
  expect(releasedIds(h)).toEqual([]);
  await h.end(inner.child, "Nested");
  await h.flush();
  expect(releasedIds(h)).toEqual([inner.child.externalSessionId]);
  await h.end(outer.child, "Combined");
  await h.flush();
  expect(releasedIds(h)).toEqual(
    [inner.child.externalSessionId, outer.child.externalSessionId].sort(),
  );

  await prompt(h, inner.child);
  await h.end(inner.child, "Answer to the user");
  const notices = h.notices.length;
  await h.flush();
  expect(h.notices.slice(notices).map((notice) => notice.externalSessionId)).toEqual([
    outer.child.externalSessionId,
  ]);
  expect((await h.get(inner.id, outer.caller)).delivery).toBe("delivered");
  expect(releasedIds(h)).toEqual([inner.child.externalSessionId]);
});

test("a subagent that the user writes to stays attached", async () => {
  const h = await fixture();
  const { child } = await delegate(h);
  h.host.acceptUserMessage(child);
  await h.end(child, "Result");
  await h.flush();
  expect(releasedIds(h)).toEqual([]);
});

test("a runtime that shares one process keeps its finished subagents attached", async () => {
  const h = await fixture();
  const { id, child } = await delegate(h, h.caller, {
    runtimeKind: "codex",
    providerId: "openai",
    modelId: "gpt",
    effort: null,
  });
  await h.end(child, "Result");
  await h.flush();
  expect((await h.get(id)).delivery).toBe("delivered");
  expect(releasedIds(h)).toEqual([]);
});
