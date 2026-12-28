import { TASK_CLOSED_STATE, type ArtifactScope } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../../../effect/host-errors";
import { decodeArtifactInput } from "../support/artifact-content";
import type { TaskService, TaskServiceUseCaseInput, TaskServiceError } from "../task-service";

type ArtifactUseCases = Pick<
  TaskService,
  | "listTaskArtifacts"
  | "readTaskArtifact"
  | "createTaskArtifact"
  | "renameTaskArtifact"
  | "replaceTaskArtifact"
  | "deleteTaskArtifact"
>;

export const createArtifactUseCases = ({
  taskStore,
  taskSessionLifecycleCoordinator,
}: TaskServiceUseCaseInput): ArtifactUseCases => {
  return {
    listTaskArtifacts(input) {
      return Effect.gen(function* () {
        const task = yield* taskStore.getTask(input);
        const artifacts = yield* taskStore.listArtifacts(input);
        return {
          artifacts,
          canManageFree: task.status !== TASK_CLOSED_STATE,
        };
      });
    },
    readTaskArtifact(input) {
      return Effect.gen(function* () {
        const stored = yield* taskStore.readArtifact(input);
        if (!stored)
          return yield* Effect.fail(
            new HostValidationError({
              field: "artifactId",
              message: "Artifact is unavailable for this task. Refresh the artifact collection.",
            }),
          );
        return {
          artifact: stored.artifact,
          dataBase64: Buffer.from(stored.content).toString("base64"),
        };
      });
    },
    createTaskArtifact(input) {
      return Effect.gen(function* () {
        const content = yield* decodeContent(input.dataBase64);
        const artifact = yield* write(input, taskStore.createArtifact({ ...input, content }));
        return { artifact };
      });
    },
    renameTaskArtifact(input) {
      return Effect.gen(function* () {
        const artifact = yield* write(input, taskStore.renameArtifact(input));
        return { artifact };
      });
    },
    replaceTaskArtifact(input) {
      return Effect.gen(function* () {
        const content = yield* decodeContent(input.dataBase64);
        const artifact = yield* write(input, taskStore.replaceArtifact({ ...input, content }));
        return { artifact };
      });
    },
    deleteTaskArtifact(input) {
      return Effect.gen(function* () {
        yield* write(input, taskStore.deleteArtifact(input));
        return { artifactId: input.artifactId };
      });
    },
  };

  /** Hold the task guard through the store transaction and its rollback or commit. */
  function write<A>(
    scope: ArtifactScope,
    action: Effect.Effect<A, TaskServiceError>,
  ): Effect.Effect<A, TaskServiceError> {
    return Effect.scoped(
      Effect.gen(function* () {
        yield* taskSessionLifecycleCoordinator.acquireLifecycle(
          scope.workspaceId,
          [scope.taskId],
          "change artifact",
        );
        return yield* action;
      }),
    );
  }
};

const decodeContent = (
  dataBase64: string,
): Effect.Effect<Uint8Array, HostValidationErrorAggregate> =>
  Effect.try({
    try: () => decodeArtifactInput(dataBase64),
    catch: (cause) =>
      cause instanceof HostValidationError
        ? cause
        : new HostValidationError({
            field: "dataBase64",
            message:
              "Cannot decode artifact content. Encode the original bytes as base64 and retry.",
            cause,
          }),
  });
