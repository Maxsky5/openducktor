import {
  CurrentBackgroundOperation,
  operationFailure,
  updateBackgroundOperation,
} from "../operation-progress/background-operation-progress";
import type {
  TaskChangeSet,
  TaskArtifactChange,
  TaskEventCursor,
  TaskEventStatusChange,
  WorkspaceRef,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { changeForTask } from "./artifact-changes";
import { TaskMutationProgressFailure } from "./task-mutation-progress-failure";
import type { TaskMutationOperation } from "./task-mutation-operation";
import type { TaskServiceError } from "./task-service";
import type { TaskMutationScope } from "./task-mutation-gates";
import type { TaskSyncService } from "./sync/task-sync-service";

const publicationStep = { id: "publish", label: "Refresh workspace task list" };

const reportPublicationFailure = <A>(publication: Effect.Effect<A, TaskServiceError>) =>
  publication.pipe(
    Effect.tapError((cause) =>
      updateBackgroundOperation((progress) =>
        progress.update({
          ...publicationStep,
          state: "failed",
          failure: operationFailure(publicationStep.id, cause),
        }),
      ),
    ),
  );

/** Keep the write, card projection, and receipt in one repository mutation gate. */
export const createMutationPublisher = ({
  taskSyncService,
}: {
  taskSyncService: Pick<TaskSyncService, "runStatusMutation" | "publishTasksUpdated">;
}) => {
  const runMutation = <A, B>(
    operation: TaskMutationOperation,
    workspace: TaskMutationScope,
    mutation: Effect.Effect<A, TaskServiceError | TaskMutationProgressFailure>,
    publishSuccess: (
      value: A,
      statusChanges: TaskEventStatusChange[],
    ) => Effect.Effect<B, TaskServiceError>,
  ): Effect.Effect<B, TaskServiceError> =>
    Effect.suspend(() =>
      taskSyncService.runStatusMutation(
        workspace,
        operation,
        mutation,
        ({ result, statusChanges }) =>
          Effect.gen(function* () {
            if (result._tag === "Failure") {
              if (result.failure instanceof TaskMutationProgressFailure) {
                const publication = reportPublicationFailure(
                  taskSyncService.publishTasksUpdated(
                    workspace,
                    result.failure.changes,
                    operation,
                    statusChanges,
                    result.failure.failure,
                    result.failure.artifactChanges,
                  ),
                );
                const tracking = yield* CurrentBackgroundOperation;
                // The tracked snapshot retains a separate publication failure. The reply keeps the
                // original mutation failure and its type.
                if (tracking) yield* publication.pipe(Effect.result);
                else yield* publication;
                return yield* Effect.fail(result.failure.failure);
              }
              return yield* Effect.fail(result.failure);
            }
            return yield* reportPublicationFailure(publishSuccess(result.success, statusChanges));
          }),
      ),
    );

  return {
    publish<A>(
      operation: TaskMutationOperation,
      input: WorkspaceRef & { taskId: string },
      mutation: Effect.Effect<A, TaskServiceError | TaskMutationProgressFailure>,
      options: {
        changes?: (result: A) => TaskChangeSet;
        artifactChanges?: (result: A) => TaskArtifactChange[];
        onCommitted?: (() => void) | undefined;
      } = {},
    ): Effect.Effect<{ value: A; cursor: TaskEventCursor }, TaskServiceError> {
      return runMutation(operation, input, mutation, (value, statusChanges) => {
        options.onCommitted?.();
        return taskSyncService
          .publishTasksUpdated(
            input,
            options.changes?.(value) ?? changeForTask(input.taskId),
            operation,
            statusChanges,
            undefined,
            options.artifactChanges?.(value),
          )
          .pipe(Effect.map((cursor) => ({ value, cursor })));
      });
    },
    publishWhen<A>(
      operation: TaskMutationOperation,
      input: WorkspaceRef & { taskId: string },
      mutation: Effect.Effect<A, TaskServiceError | TaskMutationProgressFailure>,
      mutated: (value: A) => boolean,
    ): Effect.Effect<A, TaskServiceError> {
      return runMutation(operation, input, mutation, (value, statusChanges) =>
        mutated(value)
          ? taskSyncService
              .publishTasksUpdated(input, changeForTask(input.taskId), operation, statusChanges)
              .pipe(Effect.as(value))
          : Effect.succeed(value),
      );
    },
  };
};
