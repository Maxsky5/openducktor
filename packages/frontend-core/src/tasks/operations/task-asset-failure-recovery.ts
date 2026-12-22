import { errorMessage } from "../../lib/errors";
import type { TaskAssetFailure } from "@openducktor/contracts";
import { HostInvokeError } from "@openducktor/host-client";

export const taskAssetFailureFromError = (cause: unknown): TaskAssetFailure | null => {
  if (cause instanceof HostInvokeError && cause.failure?.kind === "task_asset") {
    return cause.failure.taskAssetFailure;
  }
  if (cause instanceof AggregateError) {
    for (const nested of cause.errors) {
      const failure = taskAssetFailureFromError(nested);
      if (failure) {
        return failure;
      }
    }
  }
  return null;
};

export const taskAssetFailureRequiresLock = (failure: TaskAssetFailure | null): boolean =>
  failure !== null && (!failure.retryAllowed || failure.durableState !== "unchanged");

export const formatTaskAssetFailure = (failure: TaskAssetFailure | null): string => {
  if (!failure) {
    return "Task asset recovery failed.";
  }
  const details = [
    failure.taskId ? `Task: ${failure.taskId}` : null,
    failure.assetIds.length > 0 ? `Assets: ${failure.assetIds.join(", ")}` : null,
    `Phase: ${failure.failedPhase}`,
    `Durable state: ${failure.durableState}`,
    failure.retryAllowed ? "Retry: allowed" : "Retry: blocked until refresh",
  ].filter((detail): detail is string => detail !== null);
  return `${failure.message} ${details.join(" · ")}`;
};

/** The message of a failed task mutation, with the recovery steps of a task asset failure. */
export const taskMutationErrorMessage = (cause: unknown): string => {
  const failure = taskAssetFailureFromError(cause);
  return failure ? formatTaskAssetFailure(failure) : errorMessage(cause);
};
