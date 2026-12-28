import { BUILTIN_TASK_ASSIGNMENT } from "../tasks/task-workflows";
import { describe, expect, test } from "bun:test";
import { Cause, Deferred, Effect, Exit } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { TaskAssetError } from "../../effect/task-asset-error";
import {
  assetTaskInput,
  captureTaskAssetError,
  createHarness,
  createTaskWithAsset,
  stageAsset,
} from "./test-support/task-asset-aware-task-store";

describe("asset-aware task store", () => {
  test("preserves an asset-free create failure from the inner task store", async () => {
    const harness = await createHarness();
    const failure = new HostOperationError({
      operation: "sqliteTaskRepository.createTask",
      message: "The task database is unavailable.",
    });
    const store = harness.createStore({
      inner: {
        ...harness.innerStore,
        createTask: () => Effect.fail(failure),
      },
    });

    const result = await Effect.runPromise(
      Effect.flip(
        store.createTask({
          ...harness.scope,
          status: "open",
          workflow: BUILTIN_TASK_ASSIGNMENT,
          task: {
            title: "Asset-free failure",
            issueType: "task",
            priority: 2,
          },
        }),
      ),
    );

    expect(result).toBe(failure);
  });

  test("retains the original cause when an asset create wraps a task-store failure", async () => {
    const harness = await createHarness();
    const staged = await stageAsset(harness);
    const failure = new HostOperationError({
      operation: "sqliteTaskRepository.createTask",
      message: "The task database is unavailable.",
    });
    const store = harness.createStore({
      persistence: {
        ...harness.registry,
        createTaskWithDescriptionAssets: () => Effect.fail(failure),
      },
    });

    const result = await captureTaskAssetError(
      store.createTask(assetTaskInput(harness, staged.assetId)),
    );

    expect(result.cause).toBe(failure);
  });

  test("restores quarantined files and preserves the previous description when the update transaction fails", async () => {
    const harness = await createHarness();
    const { staged, task, description } = await createTaskWithAsset(harness);
    const failingStore = harness.createStore({
      persistence: {
        ...harness.registry,
        updateTaskWithDescriptionAssets: () =>
          Effect.fail(
            new TaskAssetError({
              operation: "update",
              code: "database",
              taskId: task.id,
              assetIds: [staged.assetId],
              failedPhase: "save_transaction",
              durableState: "unchanged",
              retryAllowed: true,
              message: "Injected database failure.",
            }),
          ),
      },
    });

    await expect(
      Effect.runPromise(
        failingStore.updateTask({
          ...harness.scope,
          taskId: task.id,
          patch: { description: "Remove image" },
          descriptionAssets: { stagedAssetIds: [] },
        }),
      ),
    ).rejects.toThrow("Injected database failure");
    expect(
      (await Effect.runPromise(harness.store.getTask({ ...harness.scope, taskId: task.id })))
        .description,
    ).toBe(description);
    expect(
      await Effect.runPromise(
        harness.filePort.readDurable({
          workspaceId: "fairnest",
          taskId: task.id,
          assetId: staged.assetId,
        }),
      ),
    ).not.toBeNull();
  });

  test("rejects a stale concurrent save and removes only its promoted files", async () => {
    const harness = await createHarness();
    const { staged: original, task } = await createTaskWithAsset(harness);
    const first = await stageAsset(harness);
    const second = await stageAsset(harness);
    const bothUpdatesReady = await Effect.runPromise(Deferred.make<void>());
    const firstUpdateFinished = await Effect.runPromise(Deferred.make<void>());
    let updateNumber = 0;
    const registry = {
      ...harness.registry,
      updateTaskWithDescriptionAssets: (
        input: Parameters<typeof harness.registry.updateTaskWithDescriptionAssets>[0],
      ) =>
        Effect.gen(function* () {
          updateNumber += 1;
          const currentUpdate = updateNumber;
          if (currentUpdate === 1) {
            yield* Deferred.await(bothUpdatesReady);
            const result = yield* harness.registry.updateTaskWithDescriptionAssets(input);
            yield* Deferred.succeed(firstUpdateFinished, undefined);
            return result;
          }
          yield* Deferred.succeed(bothUpdatesReady, undefined);
          yield* Deferred.await(firstUpdateFinished);
          return yield* harness.registry.updateTaskWithDescriptionAssets(input);
        }),
    };
    const store = harness.createStore({
      registry,
      persistence: registry,
    });

    const retainedDescription = `![owned](odt-asset:${original.assetId})`;
    const firstDescription = `${retainedDescription}\n\n![first](odt-asset:${first.assetId})`;
    const secondDescription = `${retainedDescription}\n\n![second](odt-asset:${second.assetId})`;
    const [firstExit, secondExit] = await Promise.all([
      Effect.runPromiseExit(
        store.updateTask({
          ...harness.scope,
          taskId: task.id,
          patch: { description: firstDescription },
          descriptionAssets: { stagedAssetIds: [first.assetId] },
        }),
      ),
      Effect.runPromiseExit(
        store.updateTask({
          ...harness.scope,
          taskId: task.id,
          patch: { description: secondDescription },
          descriptionAssets: { stagedAssetIds: [second.assetId] },
        }),
      ),
    ]);

    const successfulSave = Exit.isSuccess(firstExit) ? first : second;
    const failedExit = Exit.isFailure(firstExit) ? firstExit : secondExit;
    const failedSave = Exit.isFailure(firstExit) ? first : second;
    const successfulDescription = Exit.isSuccess(firstExit) ? firstDescription : secondDescription;
    expect([firstExit, secondExit].filter(Exit.isSuccess)).toHaveLength(1);
    expect([firstExit, secondExit].filter(Exit.isFailure)).toHaveLength(1);
    if (Exit.isSuccess(failedExit)) {
      throw new Error("Expected the stale save to fail.");
    }
    expect(
      failedExit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error)[0],
    ).toMatchObject({
      _tag: "TaskAssetError",
      failedPhase: "verify_update_snapshot",
      durableState: "unchanged",
    });
    expect(
      (await Effect.runPromise(harness.innerStore.getTask({ ...harness.scope, taskId: task.id })))
        .description,
    ).toBe(successfulDescription);
    expect(
      await Effect.runPromise(
        harness.registry.listAssets({
          ...harness.scope,
          taskId: task.id,
          scope: "description",
        }),
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: original.assetId }),
        expect.objectContaining({ id: successfulSave.assetId }),
      ]),
    );
    expect(
      await Effect.runPromise(
        harness.filePort.readDurable({
          workspaceId: "fairnest",
          taskId: task.id,
          assetId: successfulSave.assetId,
        }),
      ),
    ).not.toBeNull();
    expect(
      await Effect.runPromise(
        harness.filePort.readDurable({
          workspaceId: "fairnest",
          taskId: task.id,
          assetId: failedSave.assetId,
        }),
      ),
    ).toBeNull();
    expect(
      await Effect.runPromise(
        harness.filePort.readDurable({
          workspaceId: "fairnest",
          taskId: task.id,
          assetId: original.assetId,
        }),
      ),
    ).not.toBeNull();
  }, 15_000);
});
