import {
  RUNNER_COMMAND_INPUT_SCHEMAS,
  type HostCommandInputRecord,
  type RunnerCommandName,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostChannelReply } from "../../../ports/runner-link-channel-port";
import { hostCommandFailure } from "../../router/host-invoke-failure";
import {
  createEffectHostCommandRouter,
  type CreateHostCommandRouterInput,
} from "../../router/host-command-router";
import { readLinkInput, refuseUnknownCommand } from "../runner-link-operations";

/** Runs the client commands that a server relays to the runner end of the link. */
export type RunnerCommandRunner = {
  invokeCommand(
    command: string,
    args: HostCommandInputRecord,
    signal: AbortSignal,
  ): Promise<HostChannelReply>;
};

const isRunnerCommand = (command: string): command is RunnerCommandName =>
  Object.hasOwn(RUNNER_COMMAND_INPUT_SCHEMAS, command);

/**
 * Runs the relayed client commands of a runner. A reply has the same result or error response as
 * a reply of the host channel.
 */
export const createRunnerCommandRunner = ({
  runnerId,
  handlers,
}: Pick<CreateHostCommandRouterInput, "runnerId" | "handlers">): RunnerCommandRunner => {
  const router = createEffectHostCommandRouter({ runnerId, handlers });
  return {
    invokeCommand: async (command, args, signal) => {
      if (!isRunnerCommand(command)) return refuseUnknownCommand(command);
      try {
        const input = readLinkInput(RUNNER_COMMAND_INPUT_SCHEMAS[command], args, command);
        return { result: await Effect.runPromise(router.dispatch(command, input), { signal }) };
      } catch (cause) {
        return hostCommandFailure(cause);
      }
    },
  };
};
