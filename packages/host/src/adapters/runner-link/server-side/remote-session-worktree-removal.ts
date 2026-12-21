import { RUNNER_BRANCH_INCLUDED_CAPABILITY } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import {
  applyRelayedBackgroundSteps,
  CurrentBackgroundOperation,
} from "../../../application/operation-progress/background-operation-progress";
import { HOST_ERRORS } from "../../../effect/host-errors";
import type { RunnerPort } from "../../../ports/runner-port";
import type { SessionWorktreeRemovalPort } from "../../../ports/session-worktree-removal-port";
import { runnerCaller } from "../link-caller";

/**
 * The Workspace Session worktree removal of the server. The runner of the checkout runs it in one
 * operation and sends its progress steps, which the server applies to its background operation.
 */
export const createRemoteSessionWorktreeRemoval = (
  runner: RunnerPort,
  capabilities: ReadonlySet<string>,
): SessionWorktreeRemovalPort => {
  const call = runnerCaller(runner, HOST_ERRORS);
  return {
    isBranchIncluded: (input) =>
      capabilities.has(RUNNER_BRANCH_INCLUDED_CAPABILITY)
        ? call("sessionWorktree.isBranchIncluded", input)
        : Effect.succeed(false),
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
