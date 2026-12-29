import { HostOperationError } from "../../../effect/host-errors";

/** Reports the runners that failed after the other runners finished. Steps that share one cause report it once. */
export const runnerSyncFailure = <E extends Error>(
  operation: string,
  failures: readonly E[],
): E | HostOperationError | null => {
  const distinct = [...new Map(failures.map((failure) => [failure.message, failure])).values()];
  const [first] = distinct;
  if (!first) return null;
  if (distinct.length === 1) return first;
  return new HostOperationError({
    operation,
    message: distinct.map(({ message }) => message).join("\n"),
    cause: distinct,
  });
};
