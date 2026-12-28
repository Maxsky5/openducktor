import { expect } from "bun:test";
import { type HostCommandArgs, RELAYED_RUNNER_COMMANDS } from "@openducktor/contracts";
import { Effect } from "effect";
import { createEffectHostCommandRouter } from "../interface/router/host-command-router";
import { hostErrorResponse } from "../interface/router/host-invoke-failure";
import { createRunnerCommandRelay } from "../interface/runner-link/server/runner-command-relay";
import type { RunnerCoreLink } from "./runner-core-link";
import { TEST_RUNNER_ID } from "./runner-id";

type CommandInput = Exclude<HostCommandArgs, undefined>;

/**
 * Sends client commands through a server router that relays them to a runner core. Each command
 * names the test runner and gets the `defaults`.
 */
export const relayRunnerCommands = (link: RunnerCoreLink, defaults: CommandInput = {}) => {
  const server = createEffectHostCommandRouter({
    runnerId: TEST_RUNNER_ID,
    handlers: createRunnerCommandRelay(link, RELAYED_RUNNER_COMMANDS),
  });
  const dispatch = (command: string, input: CommandInput) =>
    server.dispatch(command, { runnerId: TEST_RUNNER_ID, ...defaults, ...input });
  return {
    invoke: (command: string, input: CommandInput = {}) =>
      Effect.runPromise(dispatch(command, input)),
    /** The error response that the client gets for a failed command. */
    failure: async (command: string, input: CommandInput) => {
      const failure = await Effect.runPromise(Effect.flip(dispatch(command, input)));
      // The server keeps the runner failure, so the client gets the response of the runner.
      expect(failure).toMatchObject({
        _tag: "HostOperationError",
        cause: { _tag: "RunnerOperationError" },
      });
      return hostErrorResponse(failure);
    },
  };
};
