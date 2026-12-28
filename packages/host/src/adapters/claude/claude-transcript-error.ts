import { errorMessage, HostOperationError } from "../../effect/host-errors";

/** A failed operation on a native Claude transcript file. */
export const sourceError = (operation: string, path: string, cause: unknown): HostOperationError =>
  new HostOperationError({
    operation: `claude.transcript.${operation}`,
    message: `Cannot ${operation} Claude transcript '${path}': ${errorMessage(cause)}`,
    cause,
  });

/** A plain host failure. An aggregated or annotated failure has details. */
export const isPlainHostOperationError = (cause: unknown): cause is HostOperationError =>
  cause instanceof HostOperationError && cause.details === undefined;
