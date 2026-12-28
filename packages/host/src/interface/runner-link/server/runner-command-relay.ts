import { readWire } from "@openducktor/contracts/wire-reader";
import { runnerFailure } from "../../../application/runners/runner-failure";
import { hasForeignRunner } from "./resource-scope";
import {
  HOST_COMMAND_RESULT_SCHEMAS,
  RUNNER_COMMAND_INPUT_SCHEMAS,
  type RelayedRunnerCommandName,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  HOST_ERRORS,
  HostOperationError,
  keepOrWrap,
  type HostError,
} from "../../../effect/host-errors";
import type { RunnerLinkPort } from "../../../ports/runner-port";
import { decodeCommandInput } from "../../commands/command-inputs";
import type { HostCommandArgs, HostCommandResult } from "../../router/host-command-router";

type RunnerCommandRelayHandlers<Name extends RelayedRunnerCommandName> = {
  [Command in Name]: (
    args: HostCommandArgs,
  ) => Effect.Effect<HostCommandResult<Command>, HostError>;
};

const asHostError = keepOrWrap(HOST_ERRORS);

/**
 * The server handlers of client commands that run on a runner. Each handler checks the args with
 * the strict contract input of the command, and then sends them unchanged to the runner of the
 * top-level `runnerId`. The router refuses the `runnerId` of an unknown runner before the handler
 * runs. A failed command fails with the error response of the runner, so the client gets the same
 * error as from the runner itself.
 */
export const createRunnerCommandRelay = <Name extends RelayedRunnerCommandName>(
  link: Pick<RunnerLinkPort, "relayCommand">,
  commands: readonly Name[],
): RunnerCommandRelayHandlers<Name> => {
  const relay = (command: RelayedRunnerCommandName) => (args: HostCommandArgs) =>
    Effect.gen(function* () {
      const input = yield* decodeCommandInput(RUNNER_COMMAND_INPUT_SCHEMAS[command], args, command);
      const raw = yield* link
        .relayCommand(command, args ?? {})
        .pipe(Effect.mapError((failure) => asHostError(command, failure)));
      const result = readWire(HOST_COMMAND_RESULT_SCHEMAS[command], raw);
      if (result.status !== "read")
        return yield* new HostOperationError({
          operation: command,
          message: `The runner returned an unreadable result for ${command}. Update the server and runner.`,
        });
      if (hasForeignRunner(result.data, input.runnerId))
        return yield* runnerFailure(input.runnerId, "runner_mismatch");
      // SAFETY: the command's wire schema validated the corresponding handler result.
      return result.data as HostCommandResult<Name>;
    });
  // SAFETY: the entries map each command name to its relay handler.
  return Object.fromEntries(
    commands.map((command) => [command, relay(command)]),
  ) as RunnerCommandRelayHandlers<Name>;
};
