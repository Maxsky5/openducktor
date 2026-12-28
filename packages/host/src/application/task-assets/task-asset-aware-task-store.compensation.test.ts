import {
  createBackgroundOperationProgress,
  operationFailure,
  CurrentBackgroundOperation,
} from "../operation-progress/background-operation-progress";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { TaskAssetError } from "../../effect/task-asset-error";
import {
  assetTaskInput,
  captureTaskAssetError,
  createHarness,
  createTaskWithAsset,
  injectedTaskAssetError,
  stageAsset,
} from "./test-support/task-asset-aware-task-store";

describe("asset-aware task store compensation", () => {
  test("reports obsolete IDs when post-commit update purge fails", async () => {
    const harness = await createHarness();
    const { staged, task } = await createTaskWithAsset(harness);
    const store = harness.createStore({
      filePort: {
        ...harness.filePort,
        purgeQuarantine: () =>
          Effect.fail(
            injectedTaskAssetError({
              operation: "update",
              code: "purge",
              failedPhase: "purge_quarantine",
              taskId: task.id,
              assetIds: [staged.assetId],
            }),
          ),
      },
    });

    const error = await captureTaskAssetError(
      store.updateTask({
        ...harness.scope,
        taskId: task.id,
        patch: { description: "Image removed" },
        descriptionAssets: { stagedAssetIds: [] },
      }),
    );

    expect(error.durableState).toBe("committed_cleanup_pending");
    expect(error.assetIds).toEqual([staged.assetId]);
    expect(
      (
        await Effect.runPromise(
          harness.innerStore.getTask({
            ...harness.scope,
            taskId: task.id,
          }),
        )
      ).description,
    ).toBe("Image removed");
  });

  test("retains update recovery data when promoted-file removal fails", async () => {
    const harness = await createHarness();
    const { staged: obsolete, task, description } = await createTaskWithAsset(harness);
    const added = await stageAsset(harness);
    let restoreAttempts = 0;
    let removeAttempts = 0;
    const store = harness.createStore({
      persistence: {
        ...harness.registry,
        updateTaskWithDescriptionAssets: () =>
          Effect.fail(
            injectedTaskAssetError({
              operation: "update",
              code: "database",
              failedPhase: "save_transaction",
              taskId: task.id,
            }),
          ),
      },
      filePort: {
        ...harness.filePort,
        restoreQuarantine: () => {
          restoreAttempts += 1;
          return Effect.fail(
            injectedTaskAssetError({
              operation: "update",
              code: "restore",
              failedPhase: "restore_quarantine",
              taskId: task.id,
              assetIds: [obsolete.assetId],
            }),
          );
        },
        removeDurable: () => {
          removeAttempts += 1;
          return Effect.fail(
            injectedTaskAssetError({
              operation: "update",
              code: "restore",
              failedPhase: "remove_promoted_files",
              taskId: task.id,
              assetIds: [added.assetId],
            }),
          );
        },
      },
    });

    const error = await captureTaskAssetError(
      store.updateTask({
        ...harness.scope,
        taskId: task.id,
        patch: { description: `![added](odt-asset:${added.assetId})` },
        descriptionAssets: { stagedAssetIds: [added.assetId] },
      }),
    );

    expect(error.durableState).toBe("unknown");
    expect(new Set(error.assetIds)).toEqual(new Set([obsolete.assetId, added.assetId]));
    expect(restoreAttempts).toBe(0);
    expect(removeAttempts).toBe(1);
    expect(
      (
        await Effect.runPromise(
          harness.innerStore.getTask({
            ...harness.scope,
            taskId: task.id,
          }),
        )
      ).description,
    ).toBe(description);
  });

  test("compensates a promotion failure by removing the newly created task", async () => {
    const harness = await createHarness();
    const staged = await stageAsset(harness);
    const store = harness.createStore({
      filePort: {
        ...harness.filePort,
        promote: () =>
          Effect.fail(
            injectedTaskAssetError({
              operation: "create",
              code: "promotion",
              failedPhase: "promote_staged_file",
              assetIds: [staged.assetId],
            }),
          ),
      },
    });

    const error = await captureTaskAssetError(
      store.createTask(assetTaskInput(harness, staged.assetId)),
    );

    expect(error.failedPhase).toBe("promote_staged_file");
    expect(await Effect.runPromise(harness.innerStore.listTasks({ ...harness.scope }))).toEqual([]);
  });

  test("removes the promoted file when the asset registration of a new task fails", async () => {
    const harness = await createHarness();
    const staged = await stageAsset(harness);
    const store = harness.createStore({
      persistence: {
        ...harness.registry,
        createTaskWithDescriptionAssets: (input) =>
          harness.registry.createTaskWithDescriptionAssets({
            ...input,
            prepareFiles: (taskId) =>
              Effect.gen(function* () {
                yield* input.prepareFiles(taskId);
                return yield* injectedTaskAssetError({
                  operation: "create",
                  code: "database",
                  failedPhase: "register_assets",
                  taskId,
                  assetIds: input.assets.map((asset) => asset.id),
                });
              }),
          }),
      },
    });

    const error = await captureTaskAssetError(
      store.createTask(assetTaskInput(harness, staged.assetId)),
    );

    expect(error.failedPhase).toBe("register_assets");
    if (!error.taskId) {
      throw new Error("Expected the create failure to retain its generated task ID.");
    }
    expect(await Effect.runPromise(harness.innerStore.listTasks({ ...harness.scope }))).toEqual([]);
    expect(
      await Effect.runPromise(
        harness.filePort.readDurable({
          workspaceId: "fairnest",
          taskId: error.taskId,
          assetId: staged.assetId,
        }),
      ),
    ).toBeNull();
  });

  test("reports unchanged state after a destination collision rolls back the task", async () => {
    const harness = await createHarness();
    const staged = await stageAsset(harness);
    const store = harness.createStore({
      persistence: {
        ...harness.registry,
        createTaskWithDescriptionAssets: (input) =>
          harness.registry.createTaskWithDescriptionAssets({
            ...input,
            prepareFiles: (taskId) =>
              Effect.gen(function* () {
                yield* harness.filePort.promote({
                  workspaceId: "fairnest",
                  taskId,
                  assetId: staged.assetId,
                  operation: "create",
                });
                return yield* input.prepareFiles(taskId);
              }),
          }),
      },
    });

    const error = await captureTaskAssetError(
      store.createTask(assetTaskInput(harness, staged.assetId)),
    );

    expect(error.failedPhase).toBe("check_destination");
    expect(error.durableState).toBe("unchanged");
    expect(error.retryAllowed).toBe(false);
    if (!error.taskId) {
      throw new Error("Expected the rolled-back task ID.");
    }
    expect(await Effect.runPromise(harness.innerStore.listTasks({ ...harness.scope }))).toEqual([]);
    expect(
      await Effect.runPromise(
        harness.filePort.readDurable({
          workspaceId: "fairnest",
          taskId: error.taskId,
          assetId: staged.assetId,
        }),
      ),
    ).not.toBeNull();
  });

  test("reports quarantine purge as the failed create cleanup phase", async () => {
    const harness = await createHarness();
    const staged = await stageAsset(harness);
    const store = harness.createStore({
      filePort: {
        ...harness.filePort,
        purgeQuarantine: () =>
          Effect.fail(
            injectedTaskAssetError({
              operation: "create",
              code: "purge",
              failedPhase: "purge_quarantine",
              assetIds: [staged.assetId],
            }),
          ),
      },
    });

    const error = await captureTaskAssetError(
      store.createTask(assetTaskInput(harness, staged.assetId, "Purge failure")),
    );

    expect(error.failedPhase).toBe("purge_create_quarantine");
    expect(error.durableState).toBe("committed_cleanup_pending");
    expect(error).toMatchObject({
      createdTask: { id: error.taskId, title: "Purge failure", status: "open" },
    });
  });

  test("reports staging discard as the failed create cleanup phase", async () => {
    const harness = await createHarness();
    const staged = await stageAsset(harness);
    const store = harness.createStore({
      staging: {
        ...harness.staging,
        discard: () =>
          Effect.fail(
            new TaskAssetError({
              operation: "stage",
              code: "purge",
              assetIds: [staged.assetId],
              failedPhase: "discard_staging",
              durableState: "unchanged",
              retryAllowed: true,
              message: "Injected staging discard failure.",
            }),
          ),
      },
    });

    const error = await captureTaskAssetError(
      store.createTask(assetTaskInput(harness, staged.assetId, "Discard failure")),
    );

    expect(error.failedPhase).toBe("discard_committed_staging");
    expect(error.durableState).toBe("committed_cleanup_pending");
    expect(error).toMatchObject({
      createdTask: { id: error.taskId, title: "Discard failure", status: "open" },
    });
  });

  test("removes the added file and restores the obsolete file when an update cannot save", async () => {
    const harness = await createHarness();
    const { staged: obsolete, task, description } = await createTaskWithAsset(harness);
    const added = await stageAsset(harness);
    const store = harness.createStore({
      persistence: {
        ...harness.registry,
        updateTaskWithDescriptionAssets: () =>
          Effect.fail(
            injectedTaskAssetError({
              operation: "update",
              code: "database",
              failedPhase: "save_transaction",
              taskId: task.id,
            }),
          ),
      },
    });

    const error = await captureTaskAssetError(
      store.updateTask({
        ...harness.scope,
        taskId: task.id,
        patch: { description: `![added](odt-asset:${added.assetId})` },
        descriptionAssets: { stagedAssetIds: [added.assetId] },
      }),
    );

    expect(error.failedPhase).toBe("save_transaction");
    expect(
      (await Effect.runPromise(harness.innerStore.getTask({ ...harness.scope, taskId: task.id })))
        .description,
    ).toBe(description);
    expect(
      await Effect.runPromise(
        harness.filePort.readDurable({
          workspaceId: "fairnest",
          taskId: task.id,
          assetId: obsolete.assetId,
        }),
      ),
    ).not.toBeNull();
    expect(
      await Effect.runPromise(
        harness.filePort.readDurable({
          workspaceId: "fairnest",
          taskId: task.id,
          assetId: added.assetId,
        }),
      ),
    ).toBeNull();
  });

  test("returns created_partial with task and asset IDs when rollback file cleanup fails", async () => {
    const harness = await createHarness();
    const staged = await stageAsset(harness);
    let removeAttempts = 0;
    let purgeAttempts = 0;
    const store = harness.createStore({
      persistence: {
        ...harness.registry,
        createTaskWithDescriptionAssets: (input) =>
          harness.registry.createTaskWithDescriptionAssets({
            ...input,
            prepareFiles: (taskId) =>
              Effect.gen(function* () {
                yield* input.prepareFiles(taskId);
                return yield* injectedTaskAssetError({
                  operation: "create",
                  code: "database",
                  failedPhase: "register_assets",
                  taskId,
                  assetIds: input.assets.map((asset) => asset.id),
                });
              }),
          }),
      },
      filePort: {
        ...harness.filePort,
        purgeQuarantine: (quarantineId) => {
          purgeAttempts += 1;
          return harness.filePort.purgeQuarantine(quarantineId);
        },
        removeDurable: (input) => {
          removeAttempts += 1;
          return Effect.fail(
            injectedTaskAssetError({
              operation: "create",
              code: "restore",
              failedPhase: "remove_promoted_files",
              taskId: input.taskId,
              assetIds: input.assetIds,
            }),
          );
        },
      },
    });

    const error = await captureTaskAssetError(
      store.createTask(assetTaskInput(harness, staged.assetId)),
    );

    expect(error.durableState).toBe("created_partial");
    expect(error.retryAllowed).toBe(false);
    expect(error.taskId).toBeTruthy();
    expect(error.assetIds).toEqual([staged.assetId]);
    expect(removeAttempts).toBe(1);
    expect(purgeAttempts).toBe(0);
  });

  test("reports deleted asset IDs for purge and restoration failures", async () => {
    const purgeHarness = await createHarness();
    const purgeOwned = await createTaskWithAsset(purgeHarness);
    const purgeStore = purgeHarness.createStore({
      filePort: {
        ...purgeHarness.filePort,
        purgeQuarantine: () =>
          Effect.fail(
            injectedTaskAssetError({
              operation: "delete",
              code: "purge",
              failedPhase: "purge_quarantine",
              taskId: purgeOwned.task.id,
            }),
          ),
      },
    });
    const progress = createBackgroundOperationProgress(
      {
        operationId: crypto.randomUUID(),
        hostInstanceId: "host",
        workspace: purgeHarness.scope,
        target: { kind: "task", taskId: purgeOwned.task.id },
      },
      () => {},
    );
    const purgeError = await captureTaskAssetError(
      purgeStore
        .deleteTask({
          ...purgeHarness.scope,
          taskId: purgeOwned.task.id,
        })
        .pipe(Effect.provideService(CurrentBackgroundOperation, progress)),
    );
    expect(progress.settle(operationFailure("task_delete", purgeError)).steps).toMatchObject([
      { id: "task-delete", state: "completed" },
      { id: "attachments", state: "failed" },
    ]);
    expect(purgeError.durableState).toBe("committed_cleanup_pending");
    expect(purgeError.assetIds).toEqual([purgeOwned.staged.assetId]);

    const restoreHarness = await createHarness();
    const restoreOwned = await createTaskWithAsset(restoreHarness);
    const restoreStore = restoreHarness.createStore({
      inner: {
        ...restoreHarness.innerStore,
        deleteTask: (input) =>
          Effect.fail(
            injectedTaskAssetError({
              operation: "delete",
              code: "database",
              failedPhase: "delete_task",
              taskId: input.taskId,
            }),
          ),
      },
      filePort: {
        ...restoreHarness.filePort,
        restoreQuarantine: () =>
          Effect.fail(
            injectedTaskAssetError({
              operation: "delete",
              code: "restore",
              failedPhase: "restore_quarantine",
              taskId: restoreOwned.task.id,
            }),
          ),
      },
    });
    const restoreError = await captureTaskAssetError(
      restoreStore.deleteTask({
        ...restoreHarness.scope,
        taskId: restoreOwned.task.id,
      }),
    );
    expect(restoreError.durableState).toBe("unknown");
    expect(restoreError.assetIds).toEqual([restoreOwned.staged.assetId]);
  });
});
