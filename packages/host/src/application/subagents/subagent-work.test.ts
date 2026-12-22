import { expect, test } from "bun:test";
import type { AgentSessionLiveRef } from "@openducktor/contracts";
import { Effect } from "effect";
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
