import { test, expect } from "bun:test";
import { Effect } from "effect";
import { CurrentLaunchPosition } from "./agent-message-queue-admission";
import { createHarness, ref, target, scope } from "./test-support/agent-message-delivery-harness";
test("holds steer and reserves the position of a launch before later messages during a move", async () => {
  const h = createHarness(undefined, undefined, () => true);
  await h.submit("first");
  await h.submit("later", "steer");
  const position = { earlier: new Set(["submission-first"]), inserted: new Set<string>() };
  await Effect.runPromise(
    h.service
      .submit({
        ...target,
        mode: "default",
        submissionId: "launch",
        parts: [{ kind: "text", text: "launch" }],
      })
      .pipe(Effect.provideService(CurrentLaunchPosition, position)),
  );
  expect(h.queueTexts()).toEqual(["first:queued", "launch:queued", "later:queued"]);
  expect(h.sentTexts()).toEqual([]);
  const moved = { ...ref, runnerId: crypto.randomUUID(), workingDirectory: "/new" };
  h.service.moveQueue(ref, moved, new Map());
  expect(h.service.listQueues(scope)).toEqual([]);
  const [queue] = h.service.listQueues({
    runnerId: moved.runnerId,
    workspaceId: scope.workspaceId,
  });
  expect(queue?.entries.map((e) => e.submissionId)).toEqual([
    "submission-first",
    "launch",
    "submission-later",
  ]);
});

test("queue actions cannot steer held messages and a delegated stop preserves the pause on transfer", async () => {
  const h = createHarness(undefined, undefined, () => true);
  await h.submit("keep");
  await expect(h.manage({ kind: "steer", submissionId: "submission-keep" })).rejects.toThrow(
    "move",
  );
  await Effect.runPromise(h.service.cancelQueue(ref));
  expect(h.queueTexts()).toEqual(["keep:queued"]);
  expect(h.sentTexts()).toEqual([]);
  const moved = { ...ref, runnerId: crypto.randomUUID(), workingDirectory: "/new" };
  h.service.moveQueue(ref, moved, new Map());
  const [queue] = h.service.listQueues(moved);
  expect(queue?.entries.map((entry) => entry.submissionId)).toEqual(["submission-keep"]);
  expect(queue?.pause?.message).toBe("You stopped the agent.");
});
