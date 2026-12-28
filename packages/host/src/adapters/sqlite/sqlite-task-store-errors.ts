import { Data } from "effect";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { errorMessage, HostOperationError, toHostOperationError } from "../../effect/host-errors";
import { TASK_STORE_ERRORS, type TaskStoreError } from "../../ports/task-repository-ports";

export type SqliteTaskStoreReadError = SqliteTaskStoreDataError | TaskStoreError;
export type SqliteTaskStoreWriteError = SqliteTaskStoreDataError | TaskStoreError;

type SqliteTaskStoreAdapterErrorDetails = {
  databasePath: string;
  field?: string;
};

export type SqliteTaskStoreDataErrorDetails = {
  readonly workspaceId?: string;
  readonly taskId?: string;
  readonly sessionId?: string;
  readonly externalSessionId?: string;
  readonly sourcePath?: string;
  readonly position?: number;
  readonly code?: string;
  readonly value?: number;
};

export class SqliteTaskStoreDataError extends Data.TaggedError("SqliteTaskStoreDataError")<{
  readonly message: string;
  readonly field?: string | undefined;
  readonly cause?: unknown | undefined;
  readonly details?: Readonly<SqliteTaskStoreDataErrorDetails>;
}> {}

const isTaskStoreError = (cause: unknown): cause is TaskStoreError =>
  TASK_STORE_ERRORS.some((ErrorClass) => cause instanceof ErrorClass);

export const mapSqliteTaskStoreAdapterError = (
  operation: string,
  databasePath: string,
  cause: unknown,
): TaskStoreError => {
  if (cause instanceof HostOperationError && cause.cause instanceof DrizzleQueryError) {
    const queryCause = cause.cause.cause;
    return new HostOperationError({
      operation: cause.operation,
      message: queryCause
        ? errorMessage(queryCause)
        : "The task-store query failed. Check the task-store database and retry.",
      cause: queryCause,
      details: { databasePath },
    });
  }
  if (cause instanceof SqliteTaskStoreDataError) {
    const details: SqliteTaskStoreAdapterErrorDetails = {
      databasePath,
      ...cause.details,
    };
    if (cause.field !== undefined) {
      details.field = cause.field;
    }
    return new HostOperationError({
      operation,
      message: cause.message,
      cause,
      details,
    });
  }

  if (isTaskStoreError(cause)) {
    return cause;
  }

  return toHostOperationError(cause, operation, { databasePath });
};
