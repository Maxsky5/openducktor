import { BUILTIN_TASK_ASSIGNMENT } from "../../tasks/task-workflows";
import { afterEach } from "bun:test";
import type { TaskAssetFailure } from "@openducktor/contracts";
import { Cause, Effect, Exit, Option } from "effect";
import { createNodeTaskAssetFilePort } from "../../../adapters/task-assets/filesystem-task-asset-file-port";
import { createSqliteTaskAssetRegistry } from "../../../adapters/sqlite/sqlite-task-asset-registry";
import { createSqliteTaskStoreHarness } from "../../../adapters/sqlite/sqlite-task-store-test-support";
import { TaskAssetError } from "../../../effect/task-asset-error";
import type { TaskStorePort } from "../../../ports/task-repository-ports";
import { createTaskAssetAwareTaskStore } from "../task-asset-aware-task-store";
import type { TaskAssetAwareMutationDependencies } from "../task-asset-aware-task-store-support";
import { createTaskAssetStagingService } from "../task-asset-staging-service";

const PNG_BASE64 =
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
  /** A store with the ports of the harness, except the ports that a test replaces. */
  const createStore = (overrides: Partial<TaskAssetAwareMutationDependencies> = {}) =>
    createTaskAssetAwareTaskStore({
      inner: sqlite.store,
      filePort,
      registry,
      persistence: registry,
      staging,
      ...overrides,
    });
  return {
    ...sqlite,
    innerStore: sqlite.store,
    filePort,
    registry,
    staging,
    createStore,
    store: createStore(),
  };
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

type Harness = Awaited<ReturnType<typeof createHarness>>;

export const stageAsset = ({ staging }: Harness) =>
  Effect.runPromise(
    staging.stage({
      workspaceId: "fairnest",
      scope: "description",
      originalName: "owned.png",
      declaredMediaType: "image/png",
      bytesBase64: PNG_BASE64,
    }),
  );

/** The input of a new task whose description shows the staged asset. */
export const assetTaskInput = ({ scope }: Harness, assetId: string, title = "Asset owner") =>
  ({
    ...scope,
    status: "open",
    workflow: BUILTIN_TASK_ASSIGNMENT,
    task: {
      title,
      issueType: "task",
      priority: 2,
      description: `![image](odt-asset:${assetId})`,
    },
    descriptionAssets: { stagedAssetIds: [assetId] },
  }) satisfies Parameters<TaskStorePort["createTask"]>[0];

export const createTaskWithAsset = async (harness: Harness) => {
  const staged = await stageAsset(harness);
  const input = assetTaskInput(harness, staged.assetId);
  const task = await Effect.runPromise(harness.store.createTask(input));
  return { staged, task, description: input.task.description };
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
