import {
  RUNNER_PROVED_REMOVAL_CAPABILITY,
  RUNNER_SESSION_LEFTOVER_CAPABILITY,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import {
  applyRelayedBackgroundSteps,
  CurrentBackgroundOperation,
} from "../../../application/operation-progress/background-operation-progress";
import { HOST_ERRORS, type HostOperationError } from "../../../effect/host-errors";
import type { RunnerPort } from "../../../ports/runner-port";
import type { SessionWorktreeRemovalPort } from "../../../ports/session-worktree-removal-port";
import { runnerCaller } from "../link-caller";

/**
 * The Workspace Session worktree removal of the server. The runner of the checkout runs it in one
 * operation and sends its progress steps, which the server applies to its background operation.
 */
export const createRemoteSessionWorktreeRemoval = (
  runner: RunnerPort,
  capabilities: Effect.Effect<ReadonlySet<string>, HostOperationError>,
): SessionWorktreeRemovalPort => {
  const call = runnerCaller(runner, HOST_ERRORS);
  return {
    // Without the read, the checks of the checkout refuse such a folder.
    readLeftover: (request) =>
      Effect.flatMap(capabilities, (current) =>
        current.has(RUNNER_SESSION_LEFTOVER_CAPABILITY)
          ? call("sessionWorktree.readLeftover", request)
          : Effect.succeed(null),
      ),
    checksProvedHead: () =>
      Effect.map(capabilities, (current) => current.has(RUNNER_PROVED_REMOVAL_CAPABILITY)),
    removeSessionWorktree: (removal) =>
      Effect.gen(function* () {
        const progress = yield* CurrentBackgroundOperation;
        yield* call(
          "sessionWorktree.remove",
          removal,
          progress === undefined
            ? undefined
            : (steps) => applyRelayedBackgroundSteps(progress, steps),
        );
      }),
  };
};
