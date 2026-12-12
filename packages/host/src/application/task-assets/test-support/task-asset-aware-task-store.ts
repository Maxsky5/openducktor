import { BUILTIN_TASK_ASSIGNMENT } from "../../tasks/task-workflows";
import { afterEach } from "bun:test";
import type { TaskAssetFailure } from "@openducktor/contracts";
import { Cause, Effect, Exit, Option } from "effect";
import { createNodeTaskAssetFilePort } from "../../../adapters/task-assets/filesystem-task-asset-file-port";
import { createSqliteTaskAssetRegistry } from "../../../adapters/sqlite/sqlite-task-asset-registry";
import { createSqliteTaskStoreHarness } from "../../../adapters/sqlite/sqlite-task-store-test-support";
import { TaskAssetError } from "../../../effect/task-asset-error";
import { createTaskAssetAwareTaskStore } from "../task-asset-aware-task-store";
import { createTaskAssetStagingService } from "../task-asset-staging-service";

export const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const cleanups = new Set<() => Promise<void>>();

afterEach(async () => {
  await Promise.all(Array.from(cleanups, (cleanup) => cleanup()));
  cleanups.clear();
});

export const createHarness = async () => {
  const sqlite = await createSqliteTaskStoreHarness();
  cleanups.add(sqlite.cleanup);
  const filePort = createNodeTaskAssetFilePort({
    configDir: sqlite.configDir,
    configDirScope: "test",
  });
  const staging = createTaskAssetStagingService(filePort);
  const registry = createSqliteTaskAssetRegistry({
    contextProvider: sqlite.contextProvider,
  });
  const store = createTaskAssetAwareTaskStore({
    inner: sqlite.store,
    filePort,
    registry,
    persistence: registry,
    staging,
    resolveWorkspaceId: () => Effect.succeed("fairnest"),
  });
  return { ...sqlite, innerStore: sqlite.store, filePort, registry, staging, store };
};

export const injectedTaskAssetError = ({
  operation,
  code,
  failedPhase,
  taskId,
  assetIds = [],
}: {
  operation: "create" | "update" | "delete";
  code: "promotion" | "database" | "restore" | "purge";
  failedPhase: string;
  taskId?: string;
  assetIds?: string[];
}) => {
  const failure: TaskAssetFailure = {
    operation,
    code,
    assetIds,
    failedPhase,
    durableState: "unchanged",
    retryAllowed: true,
    message: `Injected ${failedPhase} failure.`,
  };
  if (taskId) {
    failure.taskId = taskId;
  }
  return new TaskAssetError(failure);
};

export const createTaskWithAsset = async (harness: Awaited<ReturnType<typeof createHarness>>) => {
  const staged = await Effect.runPromise(
    harness.staging.stage({
      workspaceId: "fairnest",
      scope: "description",
      originalName: "owned.png",
      declaredMediaType: "image/png",
      bytesBase64: PNG_BASE64,
    }),
  );
  const description = `![image](odt-asset:${staged.assetId})`;
  const task = await Effect.runPromise(
    harness.store.createTask({
      ...harness.scope,
      status: "open",
      workflow: BUILTIN_TASK_ASSIGNMENT,
      task: {
        title: "Asset owner",
        issueType: "task",
        priority: 2,
        description,
      },
      descriptionAssets: { stagedAssetIds: [staged.assetId] },
    }),
  );
  return { staged, task, description };
};

export const captureTaskAssetError = async <A>(effect: Effect.Effect<A, unknown>) => {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) {
    throw new Error("Expected a task asset failure.");
  }
  const failure = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
  if (failure instanceof TaskAssetError) {
    return failure;
  }
  throw new Error("Expected a typed task asset failure.");
};
