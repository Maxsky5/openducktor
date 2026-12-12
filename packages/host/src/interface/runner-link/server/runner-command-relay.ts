import {
  RUNNER_COMMAND_INPUT_SCHEMAS,
  type RelayedRunnerCommandName,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HOST_ERRORS, keepOrWrap, type HostError } from "../../../effect/host-errors";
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
  const relay = (command: Name) => (args: HostCommandArgs) => {
    const relayed = link.relayCommand(command, args ?? {}).pipe(
      // SAFETY: the runner ran the same command, so its JSON result is the result of the command.
      Effect.map((result) => result as HostCommandResult<Name>),
      Effect.mapError((failure) => asHostError(command, failure)),
    );
    return decodeCommandInput(RUNNER_COMMAND_INPUT_SCHEMAS[command], args, command).pipe(
      Effect.andThen(relayed),
    );
  };
  // SAFETY: the entries map each command name to its relay handler.
  return Object.fromEntries(
    commands.map((command) => [command, relay(command)]),
  ) as RunnerCommandRelayHandlers<Name>;
};
