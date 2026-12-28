import { runtimeOperationFailureSchema, type HostErrorResponse } from "@openducktor/contracts";
import { Cause, Data, Option } from "effect";
import { z } from "zod";

export type HostErrorDetails<Details extends object> = Readonly<Details>;

export class HostValidationError<Details extends object = never> extends Data.TaggedError(
  "HostValidationError",
)<{
  readonly message: string;
  readonly field?: string | undefined;
  readonly cause?: unknown | undefined;
  readonly details?: HostErrorDetails<Details>;
}> {}

export class HostDependencyError<Details extends object = never> extends Data.TaggedError(
  "HostDependencyError",
)<{
  readonly message: string;
  readonly dependency: string;
  readonly operation?: string | undefined;
  readonly cause?: unknown | undefined;
  readonly details?: HostErrorDetails<Details>;
}> {}

export class HostOperationError<Details extends object = never> extends Data.TaggedError(
  "HostOperationError",
)<{
  readonly message: string;
  readonly operation: string;
  readonly cause?: unknown | undefined;
  readonly details?: HostErrorDetails<Details>;
}> {}

export class HostResourceError<Details extends object = never> extends Data.TaggedError(
  "HostResourceError",
)<{
  readonly message: string;
  readonly resource: string;
  readonly operation?: string | undefined;
  readonly cause?: unknown | undefined;
  readonly details?: HostErrorDetails<Details>;
}> {}

export class HostPathAccessError<Details extends object = never> extends Data.TaggedError(
  "HostPathAccessError",
)<{
  readonly message: string;
  readonly path: string;
  readonly operation: string;
  readonly cause?: unknown | undefined;
  readonly details?: HostErrorDetails<Details>;
}> {}

export class HostPathNotFoundError<Details extends object = never> extends Data.TaggedError(
  "HostPathNotFoundError",
)<{
  readonly message: string;
  readonly path: string;
  readonly operation: string;
  readonly cause?: unknown | undefined;
  readonly details?: HostErrorDetails<Details>;
}> {}

export class HostInvariantError<Details extends object = never> extends Data.TaggedError(
  "HostInvariantError",
)<{
  readonly message: string;
  readonly invariant: string;
  readonly details?: HostErrorDetails<Details>;
}> {}

/** A settings file that the user must correct, back up, or restore before the host can start. */
export class SettingsFileError extends Data.TaggedError("SettingsFileError")<{
  readonly reason: "invalid" | "backupConflict" | "databaseMissing";
  readonly path: string;
  readonly message: string;
  readonly backupPath?: string | undefined;
  readonly cause?: unknown | undefined;
}> {}

/**
 * The other end of a runner link ran an operation, and it failed. It keeps the error response of
 * that end, so the user sees its cause and next action unchanged.
 */
export class RunnerOperationError extends Data.TaggedError("RunnerOperationError")<{
  readonly message: string;
  readonly operation: string;
  readonly response: HostErrorResponse;
}> {}

/** The failure of `operation` on the other end of a runner link, with its error response. */
export const runnerOperationError = (
  operation: string,
  response: HostErrorResponse,
): RunnerOperationError =>
  new RunnerOperationError({
    operation,
    message: response.message ?? response.error ?? `${operation} failed on the other end.`,
    response,
  });

export type HostDependencyErrorAggregate = HostDependencyError<object>;
export type HostInvariantErrorAggregate = HostInvariantError<object>;
export type HostOperationErrorAggregate = HostOperationError<object>;
export type HostPathAccessErrorAggregate = HostPathAccessError<object>;
export type HostPathNotFoundErrorAggregate = HostPathNotFoundError<object>;
export type HostResourceErrorAggregate = HostResourceError<object>;
export type HostValidationErrorAggregate = HostValidationError<object>;

/** The classes of the typed errors of a port. */
export type ErrorClasses = readonly (abstract new (...args: never[]) => Error)[];
/** The union of the errors of a class tuple. */
export type ErrorOf<Classes extends ErrorClasses> = InstanceType<Classes[number]>;

export const HOST_ERRORS = [
  HostDependencyError,
  HostInvariantError,
  HostOperationError,
  HostPathAccessError,
  HostPathNotFoundError,
  HostResourceError,
  HostValidationError,
  SettingsFileError,
] as const satisfies ErrorClasses;
export type HostError = ErrorOf<typeof HOST_ERRORS>;

export const isHostError = (cause: unknown): cause is HostError =>
  HOST_ERRORS.some((ErrorClass) => cause instanceof ErrorClass);

/**
 * Narrows a failure to the errors of a port: it keeps a failure of one of `classes` or a
 * `HostOperationError`, and wraps any other failure in a `HostOperationError` of `operation`. The
 * wrapper keeps the failure as its cause, so a client gets the error response of a runner failure
 * unchanged.
 */
export const keepOrWrap =
  <const Classes extends ErrorClasses>(classes: Classes) =>
  (operation: string, failure: Error): ErrorOf<Classes> | HostOperationErrorAggregate => {
    if (failure instanceof HostOperationError) return failure;
    if (classes.some((ErrorClass) => failure instanceof ErrorClass)) {
      // SAFETY: the failure is an instance of one of the classes.
      return failure as ErrorOf<Classes>;
    }
    return new HostOperationError({ operation, message: failure.message, cause: failure });
  };

/** Keeps a failure of `ErrorClass`, and wraps any other failure with `wrap`. */
export const keepOr =
  <Kept extends Error, Wrapped extends Error>(
    ErrorClass: abstract new (...args: never[]) => Kept,
    wrap: (failure: Error) => Wrapped,
  ) =>
  (failure: Error): Kept | Wrapped =>
    failure instanceof ErrorClass ? failure : wrap(failure);

export const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

/** Lists the message of each failure, then of each defect, without tags or stacks. */
export const causeMessages = (cause: Cause.Cause<unknown>): string[] => {
  const failures = cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error);
  const defects = cause.reasons.filter(Cause.isDieReason).map((reason) => reason.defect);
  const messages = [...failures, ...defects].map(errorMessage);
  return messages.length > 0 ? messages : ["The operation was interrupted."];
};

/** Describes a cause for users: the message of each failure and defect, without tags or stacks. */
export const causeMessage = (cause: Cause.Cause<unknown>): string =>
  causeMessages(cause).join("\n");

const nodeErrorCodeSchema = z.object({ code: z.string() });

/** Keeps a validation error. Any other cause becomes a validation error with its message. */
export const toHostValidationError = (cause: unknown): HostValidationErrorAggregate =>
  cause instanceof HostValidationError
    ? cause
    : new HostValidationError({ message: errorMessage(cause), cause });

/** The error code of a failed Node.js API, such as `ENOENT`. */
export const nodeErrorCode = (cause: unknown): string | null => {
  const parsed = nodeErrorCodeSchema.safeParse(cause);
  return parsed.success ? parsed.data.code : null;
};

const errorCauseSchema = z.looseObject({ cause: z.unknown().optional() });

/** Returns the first error in the `cause` chain, from `cause` inward, that matches `predicate`. */
export const findInCauseChain = <Match>(
  cause: unknown,
  predicate: (cause: unknown) => cause is Match,
): Match | null => {
  const visited = new Set<unknown>();
  let current = cause;
  while (!visited.has(current)) {
    visited.add(current);
    if (predicate(current)) return current;
    const parsed = errorCauseSchema.safeParse(current);
    if (!parsed.success) return null;
    current = parsed.data.cause;
  }
  return null;
};

const errorMessageSchema = z.looseObject({ message: z.string() });

/**
 * The message of an error and of each error in its `cause` chain, for host logs only. A
 * client-facing error keeps its own message, because a native cause can name internal details.
 */
export const causeChainMessage = (cause: unknown): string => {
  const messages: string[] = [];
  const visited = new Set<unknown>();
  let current = cause;
  while (current !== undefined && current !== null && !visited.has(current)) {
    visited.add(current);
    const parsed = errorMessageSchema.safeParse(current);
    const message = parsed.success ? parsed.data.message : String(current);
    if (!messages.includes(message)) messages.push(message);
    const next = errorCauseSchema.safeParse(current);
    current = next.success ? next.data.cause : undefined;
  }
  return messages.join(" Cause: ");
};

export const hasNestedNodeErrorCode = (cause: unknown, code: string): boolean =>
  findInCauseChain(cause, (link): link is { code: string } => nodeErrorCode(link) === code) !==
  null;

/** A Node error for a path that does not exist or has a file in place of a directory. */
export const isPathNotFoundError = (cause: unknown): cause is { code: "ENOENT" | "ENOTDIR" } =>
  nodeErrorCode(cause) === "ENOENT" || nodeErrorCode(cause) === "ENOTDIR";

const toHostPathAccessError = <Details extends object>(
  cause: unknown,
  operation: string,
  path: string,
  details?: HostErrorDetails<Details>,
): HostPathAccessError<Details> => {
  const message = errorMessage(cause);
  if (details === undefined) {
    return new HostPathAccessError({ operation, path, message, cause });
  }
  return new HostPathAccessError({ operation, path, message, cause, details });
};

export function toHostPathStatError(
  cause: unknown,
  operation: string,
  path: string,
): HostPathAccessError<never> | HostPathNotFoundError<never>;
export function toHostPathStatError<Details extends object>(
  cause: unknown,
  operation: string,
  path: string,
  details: HostErrorDetails<Details>,
): HostPathAccessError<Details> | HostPathNotFoundError<Details>;
export function toHostPathStatError<Details extends object>(
  cause: unknown,
  operation: string,
  path: string,
  details?: HostErrorDetails<Details>,
): HostPathAccessError<Details> | HostPathNotFoundError<Details> {
  if (!isPathNotFoundError(cause)) {
    return toHostPathAccessError(cause, operation, path, details);
  }
  const message = errorMessage(cause);
  if (details === undefined) {
    return new HostPathNotFoundError({ operation, path, message, cause });
  }
  return new HostPathNotFoundError({ operation, path, message, cause, details });
}

export function toHostOperationError(
  cause: unknown,
  operation: string,
): HostOperationError<never> | HostOperationErrorAggregate;
export function toHostOperationError<Details extends object>(
  cause: unknown,
  operation: string,
  details: HostErrorDetails<Details>,
): HostOperationError<Details> | HostOperationErrorAggregate;
export function toHostOperationError<Details extends object>(
  cause: unknown,
  operation: string,
  details?: HostErrorDetails<Details>,
): HostOperationError<Details> | HostOperationErrorAggregate {
  if (isHostError(cause)) {
    if (cause instanceof HostOperationError) {
      return cause;
    }
    if (details === undefined) {
      return new HostOperationError({ operation, message: cause.message, cause });
    }
    return new HostOperationError({ operation, message: cause.message, cause, details });
  }

  const message = errorMessage(cause);
  if (details === undefined) {
    return new HostOperationError({ operation, message, cause });
  }
  return new HostOperationError({ operation, message, cause, details });
}

export const causeToHostBoundaryError = <Failure>(
  cause: Cause.Cause<Failure>,
): Failure | HostOperationError<{ defect: true }> => {
  const firstFailure = Cause.findErrorOption(cause);
  if (Option.isSome(firstFailure)) {
    return firstFailure.value;
  }

  return new HostOperationError({
    operation: "host.effect.run",
    message: Cause.pretty(cause),
    details: { defect: true },
  });
};

export const readRuntimeOperationFailure = (
  cause: unknown,
):
  | {
      kind: "runtime_operation";
      runtimeOperationFailure: import("@openducktor/contracts").RuntimeOperationFailure;
    }
  | undefined => {
  const parsed = z
    .object({
      failure: z.object({
        kind: z.literal("runtime_operation"),
        runtimeOperationFailure: runtimeOperationFailureSchema,
      }),
    })
    .safeParse(cause);
  if (parsed.success) return parsed.data.failure;
  if (cause instanceof HostOperationError && cause.cause !== cause)
    return readRuntimeOperationFailure(cause.cause);
  return undefined;
};
