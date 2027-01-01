import { describe, expect, test } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import { HostOperationError } from "../../../effect/host-errors";
import { createTaskServiceWithMutationProgressTestDouble } from "../../../test-support/task-service-test-double";
import { createEventPublishingTaskService } from "../event-publishing-task-service";
import { outsideMutationGate } from "../task-mutation-gates";
import type { TaskMutationOperation } from "../task-mutation-operation";
import {
  createEventBus,
  createTaskSyncServiceForTest,
  syncWorkspace,
} from "./task-sync-service.test-support";

const workspaceId = "repo";
const cleanedTask = { workspaceId, taskId: "task-1" };
const otherTask = { workspaceId, taskId: "task-2" };

/** Gives every ready fiber enough turns to go as far as it can. */
const settle = Effect.forEach(Array.from({ length: 50 }), () => Effect.yieldNow, { discard: true });

const createSync = (order: string[]) =>
  createTaskSyncServiceForTest({
    eventBus: createEventBus().eventBus,
    taskService: {
      repoPullRequestSyncDetailed: () =>
        Effect.sync(() => {
          order.push("pull request sync");
          return { changedTaskIds: [], autoCloseFailures: [] };
        }),
    },
    workspaceSettingsService: { listWorkspaces: () => Effect.succeed([syncWorkspace()]) },
  });

/** Starts a cleanup of `task-1` that stays in its worktree removal until `finish`. */
const cleanupHarness = (operation: TaskMutationOperation) =>
  Effect.gen(function* () {
    const order: string[] = [];
    const sync = createSync(order);
    const removing = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const record = (name: string) => Effect.sync(() => void order.push(name));
    const removal = Deferred.succeed(removing, undefined).pipe(
      Effect.andThen(Deferred.await(finish)),
    );
    const run = (scope: typeof cleanedTask, name: string, by: TaskMutationOperation) =>
      sync.runStatusMutation(scope, by, record(name), () => record(`${name} published`));
    const cleanup = yield* Effect.forkChild(
      sync.runStatusMutation(
        cleanedTask,
        operation,
        record("plan").pipe(
          Effect.andThen(outsideMutationGate(removal)),
          Effect.andThen(record("status")),
        ),
        () => record("status published"),
      ),
    );
    yield* Deferred.await(removing);
    return { order, sync, finish, record, run, cleanup };
  });

describe("task cleanup gates", () => {
  test.each([
    "close-task",
    "delete-task",
    "reset-task",
    "direct-merge",
    "complete-direct-merge",
    "link-merged-pull-request",
  ] as const)("changes another task while a %s removes its worktree", async (operation) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { order, sync, finish, run, record, cleanup } = yield* cleanupHarness(operation);
        yield* run(otherTask, "update", "update-task");
        yield* run(otherTask, "agent event", "apply-task-event");
        yield* sync.runStatusMutation(
          { workspaceId },
          "create-task",
          record("create"),
          () => Effect.void,
        );
        yield* Deferred.succeed(finish, undefined);
        yield* Fiber.join(cleanup);
        expect(order).toEqual([
          "plan",
          "update",
          "update published",
          "agent event",
          "agent event published",
          "create",
          "status",
          "status published",
        ]);
      }),
    );
  });

  test("keeps the changes of the cleaned task, the other cleanups, and the pull request sync behind the cleanup", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { order, sync, finish, run, cleanup } = yield* cleanupHarness("close-task");
        const waiting = [
          run(cleanedTask, "first edit", "update-task"),
          run(cleanedTask, "second close", "close-task"),
          run(cleanedTask, "last edit", "update-task"),
          run(otherTask, "other close", "close-task"),
          sync.syncRepoPullRequests(workspaceId),
        ];
        const fibers = yield* Effect.forEach(waiting, (work) =>
          Effect.forkChild(Effect.asVoid(work), { startImmediately: true }),
        );
        yield* settle;
        expect(order).toEqual(["plan"]);
        yield* Deferred.succeed(finish, undefined);
        yield* Fiber.join(cleanup);
        yield* Effect.forEach(fibers, Fiber.join);
        expect(order.slice(0, 3)).toEqual(["plan", "status", "status published"]);
        const own = order.filter((step) => /edit|second/.test(step));
        expect(own).toEqual([
          "first edit",
          "first edit published",
          "second close",
          "second close published",
          "last edit",
          "last edit published",
        ]);
        expect(order).toContain("other close published");
        expect(order).toContain("pull request sync");
      }),
    );
  });

  test("runs the removal of an operation that is no cleanup of one task in its turn", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { order, finish, run, cleanup } = yield* cleanupHarness("apply-task-event");
        const update = yield* Effect.forkChild(run(otherTask, "update", "update-task"));
        yield* settle;
        expect(order).toEqual(["plan"]);
        yield* Deferred.succeed(finish, undefined);
        yield* Fiber.join(cleanup);
        yield* Fiber.join(update);
        expect(order).toEqual(["plan", "status", "status published", "update", "update published"]);
      }),
    );
  });

  test("releases every gate after an interrupted removal", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { order, run, cleanup } = yield* cleanupHarness("close-task");
        const again = yield* Effect.forkChild(run(cleanedTask, "close again", "close-task"));
        yield* settle;
        yield* Fiber.interrupt(cleanup);
        yield* Fiber.join(again);
        yield* run(otherTask, "other close", "close-task");
        expect(order).toEqual([
          "plan",
          "close again",
          "close again published",
          "other close",
          "other close published",
        ]);
      }),
    );
  });
});

type Service = ReturnType<typeof createEventPublishingTaskService>;
type TaskMethod = {
  [Method in keyof Service]: Parameters<Service[Method]>[0] extends { taskId: string }
    ? Method
    : never;
}[keyof Service];

/** Each method that names one task. A change must wait for a cleanup of its task. */
const taskMethods = {
  agentSessionUpdateModel: "change",
  agentSessionUpdateModelDeferredPublication: "change",
  agentSessionUpsert: "change",
  agentSessionUpsertDeferredPublication: "change",
  agentSessionsList: "read",
  applyAgentEvent: "change",
  applyStartEvent: "change",
  applyStartEventDeferredPublication: "change",
  applyTaskEvent: "change",
  closeTask: "change",
  completeDirectMerge: "change",
  createTaskArtifact: "change",
  deleteTask: "change",
  deleteTaskArtifact: "change",
  detectPullRequest: "change",
  directMerge: "change",
  findTask: "read",
  getApprovalContext: "read",
  getTaskMetadata: "read",
  getTaskWorktreeCleanupImpact: "read",
  taskWorktreeRecoveryRequired: "read",
  getTaskWorktreeRestoreOptions: "read",
  restoreTaskWorktree: "change",
  linkMergedPullRequest: "change",
  linkPullRequest: "change",
  listTaskArtifacts: "read",
  readTaskArtifact: "read",
  removeTaskWorktree: "change",
  renameTaskArtifact: "change",
  replaceTaskArtifact: "change",
  resetTask: "change",
  unlinkPullRequest: "change",
  updateTask: "change",
  upsertPullRequest: "change",
  workflowArtifactGet: "read",
  workflowArtifactSave: "change",
} satisfies Record<TaskMethod, "change" | "read">;

describe("task changes during a cleanup of their task", () => {
  // SAFETY: the table has only the keys of `TaskMethod`.
  const methods = Object.keys(taskMethods) as TaskMethod[];
  test.each(methods.filter((method) => taskMethods[method] === "change"))(
    "%s waits for the cleanup",
    async (method) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const { order, sync, finish, cleanup } = yield* cleanupHarness("close-task");
          const failure = new HostOperationError({ operation: method, message: "Stop here." });
          const failAfterRecord = () =>
            Effect.suspend(() => {
              order.push("change");
              return Effect.fail(failure);
            });
          const service = createEventPublishingTaskService({
            taskService: createTaskServiceWithMutationProgressTestDouble(
              Object.fromEntries([[method.replace("DeferredPublication", ""), failAfterRecord]]),
            ),
            taskSyncService: sync,
          });
          const call: (input: never) => Effect.Effect<unknown, unknown> = service[method];
          // SAFETY: the fake method reads no input, and the gates read only the workspace and task.
          const change = Effect.result(call(cleanedTask as never));
          const waiting = yield* Effect.forkChild(change, { startImmediately: true });
          yield* settle;
          expect(order).toEqual(["plan"]);
          yield* Deferred.succeed(finish, undefined);
          yield* Fiber.join(cleanup);
          expect(yield* Fiber.join(waiting)).toMatchObject({ _tag: "Failure", failure });
          expect(order).toEqual(["plan", "status", "status published", "change"]);
        }),
      );
    },
  );
});
