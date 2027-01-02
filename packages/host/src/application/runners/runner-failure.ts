import { runnerFailureSchema, type RunnerFailure } from "@openducktor/contracts";
import { HostOperationError } from "../../effect/host-errors";

const guidance = {
  runner_unknown: ["is not registered.", "Register the runner or select a registered runner."],
  runner_offline: ["is offline.", "Reconnect the runner and try again."],
  runner_recovering: ["is recovering its sessions.", "Wait for the runner to finish recovery."],
  runner_revoked: [
    "has been revoked.",
    "In Settings, open Runners. Reconnect the same runner with a recovery token, or forget it if its machine is lost.",
  ],
  runner_mismatch: ["does not own this resource.", "Select the runner that owns this resource."],
  checkout_missing: [
    "has no available checkout for this workspace.",
    "Check the repository folder or attach this workspace.",
  ],
  function_unavailable: [
    "does not support this operation.",
    "Update OpenDucktor on this runner to use this feature.",
  ],
  outcome_unknown: [
    "disconnected before it reported the result.",
    "Check the runner and saved state before trying again.",
  ],
} satisfies Record<RunnerFailure["kind"], [string, string]>;

const failureOf = (runnerFailure: RunnerFailure) =>
  new HostOperationError({
    operation: "runners.resolve",
    message: `${runnerFailure.message} ${runnerFailure.nextAction}`,
    details: { hostInvokeFailure: { kind: "runner", runnerFailure } },
  });

export const runnerFailure = (
  runnerId: string,
  kind: RunnerFailure["kind"],
  displayName?: string,
) => {
  const [reason, nextAction] = guidance[kind];
  return failureOf({
    kind,
    runnerId,
    message: `Runner ${displayName ?? runnerId} ${reason}`,
    nextAction,
  });
};

export const readRunnerFailure = (cause: unknown): RunnerFailure | undefined => {
  if (!(cause instanceof HostOperationError)) return;
  const detail = cause.details?.hostInvokeFailure;
  if (detail?.kind === "runner") return runnerFailureSchema.safeParse(detail.runnerFailure).data;
  if (cause.cause instanceof HostOperationError && cause.cause !== cause)
    return readRunnerFailure(cause.cause);
};

/** Recovery stopped. Waiting cannot help, so the failure names the cause and the way to replay. */
export const stalledRunnerFailure = (
  runnerId: string,
  authority: "embedded" | "remote",
  reason: string,
) =>
  failureOf({
    kind: "runner_recovering",
    runnerId,
    message: `Runner ${runnerId} is recovering its sessions. ${reason}`,
    nextAction:
      authority === "embedded"
        ? "Correct the cause, then restart OpenDucktor to replay the saved facts."
        : "Correct the cause. The runner reconnects and replays the saved facts.",
  });

/** The runner could not take work. A lost reply after dispatch has a different outcome. */
export const isRunnerUnavailable = (cause: unknown, runnerId: string) => {
  const failure = readRunnerFailure(cause);
  return (
    failure?.runnerId === runnerId &&
    (failure.kind === "runner_offline" ||
      failure.kind === "runner_recovering" ||
      failure.kind === "runner_revoked")
  );
};
