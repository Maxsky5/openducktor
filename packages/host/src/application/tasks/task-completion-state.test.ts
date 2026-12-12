import { expect, test } from "bun:test";
import { Effect } from "effect";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createLiveWorkflowObservations } from "../agent-sessions/live-workflow-observations";
import { createTaskCompletionState } from "./task-completion-state";

test("keeps recovery and retained completion observations separate for identical task IDs", async () => {
  const live = createLiveWorkflowObservations();
  // The publisher adds the embedded runner, as the composition does.
  const completion = createTaskCompletionState((observation) =>
    Effect.sync(() =>
      live.accept({
        type: "task_completion_updated",
        observation: { ...observation, runnerId: TEST_RUNNER_ID },
      }),
    ),
  );
  const first = { workspaceId: "first", taskId: "same-task" };
  const second = { ...first, workspaceId: "second" };
  const snapshotOf = (workspaceId: string) =>
    live.snapshot({ runnerId: TEST_RUNNER_ID, workspaceId }).taskCompletions;
  const original = completion.ensure(first);
  original.mergeUncertain = true;
  original.deletedBranches = [{ name: "odt/same-task", oid: "a".repeat(40) }];
  original.observation.failure = {
    stage: "merge",
    code: "task_completion_failed",
    message: "The merge outcome is unknown.",
    nextAction: "Inspect the target branch.",
  };
  await Effect.runPromise(completion.publish(original));

  const other = completion.ensure(second);
  expect(other).not.toBe(original);
  expect(other.mergeUncertain).toBeUndefined();
  other.observation.phase = "publishing";
  await Effect.runPromise(completion.publish(other));
  expect(snapshotOf(first.workspaceId).map(({ workspaceId }) => workspaceId)).toEqual([
    first.workspaceId,
  ]);
  expect(snapshotOf(second.workspaceId).map(({ workspaceId }) => workspaceId)).toEqual([
    second.workspaceId,
  ]);

  await Effect.runPromise(completion.discard(second));
  expect(completion.ensure(first)).toBe(original);
  expect(original.mergeUncertain).toBe(true);
  expect(original.deletedBranches).toEqual([{ name: "odt/same-task", oid: "a".repeat(40) }]);
  expect(snapshotOf(first.workspaceId)).toEqual([
    { ...original.observation, runnerId: TEST_RUNNER_ID },
  ]);
  expect(snapshotOf(second.workspaceId)).toEqual([]);
  expect(completion.ensure(second).observation.failure).toBeUndefined();
});
