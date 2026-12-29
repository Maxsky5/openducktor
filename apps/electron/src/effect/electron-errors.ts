import { Cause, Data, Option } from "effect";
import { z } from "zod";

const nodeErrorSchema = z.object({ code: z.string() });

export const jsonIssues = (
  issues: ReadonlyArray<{ code: string; message: string; path: readonly PropertyKey[] }>,
): Array<{ code: string; message: string; path: string[] }> =>
  issues.map((issue) => ({
    code: issue.code,
    message: issue.message,
    path: issue.path.map(String),
  }));

type ElectronErrorContext<Details extends object> = {
  readonly message: string;
  readonly operation: string;
  readonly arch?: string | undefined;
  readonly cause?: unknown | undefined;
  readonly details?: Details;
  readonly path?: string | undefined;
  readonly platform?: string | undefined;
};

export class ElectronValidationError<Details extends object = never> extends Data.TaggedError(
  "ElectronValidationError",
)<
  ElectronErrorContext<Details> & {
    readonly field?: string | undefined;
  }
> {}

export class ElectronOperationError<Details extends object = never> extends Data.TaggedError(
  "ElectronOperationError",
)<ElectronErrorContext<Details>> {}

export class ElectronLifecycleError<Details extends object = never> extends Data.TaggedError(
  "ElectronLifecycleError",
)<
  ElectronErrorContext<Details> & {
    readonly reason?: string | undefined;
  }
> {}

export type ElectronValidationErrorAggregate = ElectronValidationError<object>;
export type ElectronOperationErrorAggregate = ElectronOperationError<object>;
type ElectronLifecycleErrorAggregate = ElectronLifecycleError<object>;

export type ElectronError =
  | ElectronLifecycleErrorAggregate
  | ElectronOperationErrorAggregate
  | ElectronValidationErrorAggregate;

export const isElectronError = (cause: unknown): cause is ElectronError =>
  cause instanceof ElectronLifecycleError ||
  cause instanceof ElectronOperationError ||
  cause instanceof ElectronValidationError;

export const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

export const nodeErrorCode = (cause: unknown): string | null => {
  const parsedCause = nodeErrorSchema.safeParse(cause);
  return parsedCause.success ? parsedCause.data.code : null;
};

/** Makes a `catch` handler that adds only the operation, and the path when there is one. */
export const electronOperationFailure =
  (operation: string, path?: string) =>
  (cause: unknown): ElectronOperationError => {
    const context = { operation, message: errorMessage(cause), cause };
    return new ElectronOperationError(path === undefined ? context : { ...context, path });
  };

/** Makes an error handler that adds only the operation. */
export const electronLifecycleFailure =
  (operation: string) =>
  (cause: unknown): ElectronLifecycleError =>
    new ElectronLifecycleError({ operation, message: errorMessage(cause), cause });

export const toElectronOperationError = <Details extends object = never>(
  cause: unknown,
  operation: string,
  details?: Details,
): ElectronOperationError<Details> | ElectronOperationErrorAggregate => {
  if (cause instanceof ElectronOperationError) {
    return cause;
  }
  const message = errorMessage(cause);
  if (details === undefined) {
    return new ElectronOperationError<Details>({ operation, message, cause });
  }
  return new ElectronOperationError<Details>({ operation, message, cause, details });
};

export const causeToElectronBoundaryError = <Failure>(
  cause: Cause.Cause<Failure>,
): Failure | ElectronOperationError<{ defect: true }> => {
  const firstFailure = Cause.findErrorOption(cause);
  if (Option.isSome(firstFailure)) {
    return firstFailure.value;
  }

  return new ElectronOperationError({
    operation: "electron.effect.run",
    message: Cause.pretty(cause),
    details: { defect: true },
  });
};
