import {
  backgroundStep,
  planBackgroundSteps,
} from "../operation-progress/background-operation-progress";
import { Effect, Exit } from "effect";
import { TaskAssetError } from "../../effect/task-asset-error";
import type { TaskStorePort } from "../../ports/task-repository-ports";
import {
  asTaskAssetError,
  type TaskAssetAwareMutationDependencies,
  taskAssetPartialStateError,
} from "./task-asset-aware-task-store-support";

const deleteTask = { id: "task-delete", label: "Delete task" };
const deleteAttachments = { id: "attachments", label: "Delete task attachments" };

export const createTaskAssetAwareDelete =
  ({
    filePort,
    inner,
    registry,
  }: TaskAssetAwareMutationDependencies): TaskStorePort["deleteTask"] =>
  (input) => {
    const { workspaceId, taskId } = input;
    let quarantineId: string | null = null;
    let affectedAssetIds: string[] = [];
    let committed = false;
    const deleteRecord = Effect.gen(function* () {
      const registered = yield* registry.listAssets({
        workspaceId,
        taskId,
        scope: "description",
      });
      affectedAssetIds = registered.map((asset) => asset.id);
      quarantineId = yield* filePort.quarantineTaskDirectory({ workspaceId, taskId });
      if (!quarantineId && registered.length > 0) {
        return yield* new TaskAssetError({
          operation: "delete",
          code: "partial_state",
          taskId,
          assetIds: affectedAssetIds,
          failedPhase: "quarantine_task_directory",
          durableState: "unknown",
          retryAllowed: false,
          message: "Registered task assets are missing from durable storage.",
        });
      }
      if (quarantineId) yield* planBackgroundSteps(deleteAttachments);
      return yield* inner.deleteTask(input);
    });
    const remove = Effect.gen(function* () {
      const deleted = yield* backgroundStep(deleteTask, deleteRecord);
      committed = true;
      if (quarantineId)
        yield* backgroundStep(deleteAttachments, filePort.purgeQuarantine(quarantineId));
      return deleted;
    });

    return remove.pipe(
      Effect.catch((cause) => {
        const error = asTaskAssetError({
          cause,
          operation: "delete",
          phase: "delete_task_assets",
          message: "Failed to delete the task and its assets.",
          taskId,
        });
        if (committed) {
          return Effect.fail(
            taskAssetPartialStateError({
              operation: "delete",
              phase: "purge_deleted_task_assets",
              taskId,
              assetIds: affectedAssetIds,
              durableState: "committed_cleanup_pending",
              message: "The task was deleted, but quarantined asset cleanup is pending.",
            }),
          );
        }
        return Effect.gen(function* () {
          const restoreExit = quarantineId
            ? yield* Effect.exit(filePort.restoreQuarantine(quarantineId))
            : Exit.succeed(undefined);
          if (Exit.isFailure(restoreExit)) {
            return yield* taskAssetPartialStateError({
              operation: "delete",
              phase: "restore_deleted_task_assets",
              taskId,
              assetIds: affectedAssetIds,
              durableState: "unknown",
              message: "Task deletion failed and asset restoration was incomplete.",
            });
          }
          return yield* error;
        });
      }),
    );
  };
