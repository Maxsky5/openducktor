import type {
  HostCommandInputRecord,
  HostCommandInvokeArgs,
  HostCommandName,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import {
  type CreateHostCommandRouterInput,
  createEffectHostCommandRouter,
  type EffectHostCommandRouter,
  type HostCommandHandlerError,
  type HostCommandResult,
  type HostCommandRouter,
  toPromiseHostCommandRouter,
} from "../interface/router/host-command-router";
import { TEST_RUNNER_ID } from "./runner-id";

/** A command router of the test runner with these handlers, which returns promises. */
export const createTestHostCommandRouter = (
  input: Omit<CreateHostCommandRouterInput, "runnerId">,
) =>
  toPromiseHostCommandRouter(createEffectHostCommandRouter({ runnerId: TEST_RUNNER_ID, ...input }));

/**
 * Runs a host command of a test. The compiler checks the args of a runner command against its
 * input in `RUNNER_COMMAND_INPUT_SCHEMAS`. Send invalid input with `router.dispatch`.
 */
export function invokeHostCommand<Command extends HostCommandName>(
  router: Pick<EffectHostCommandRouter, "dispatch">,
  command: Command,
  ...args: HostCommandInvokeArgs<Command>
): Effect.Effect<HostCommandResult<Command>, HostCommandHandlerError>;
export function invokeHostCommand<Command extends HostCommandName>(
  router: Pick<HostCommandRouter, "dispatch">,
  command: Command,
  ...args: HostCommandInvokeArgs<Command>
): Promise<HostCommandResult<Command>>;
export function invokeHostCommand(
  router: Pick<EffectHostCommandRouter, "dispatch"> | Pick<HostCommandRouter, "dispatch">,
  command: HostCommandName,
  args?: HostCommandInputRecord,
) {
  return router.dispatch(command, args);
}
