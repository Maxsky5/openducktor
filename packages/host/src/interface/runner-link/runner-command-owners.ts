import type { RunnerCommandName } from "@openducktor/contracts";

/** The runner commands that a set of command handlers runs. */
type RunnerCommandsOf<Handlers> = Extract<keyof Handlers, RunnerCommandName>;

/** No error when the runner commands of `Handlers` are exactly `Owned`, else the wrong commands. */
type OwnedRunnerCommandsCheck<Handlers, Owned extends RunnerCommandName> = [
  Exclude<RunnerCommandsOf<Handlers>, Owned>,
] extends [never]
  ? [Exclude<Owned, RunnerCommandsOf<Handlers>>] extends [never]
    ? unknown
    : { missingRunnerCommands: Exclude<Owned, RunnerCommandsOf<Handlers>> }
  : { runnerCommandsOfTheOtherSide: Exclude<RunnerCommandsOf<Handlers>, Owned> };

/**
 * Returns the command handlers of one side of the runner link unchanged. The call compiles only
 * when the handlers run exactly the runner commands `Owned` of that side. Thus a new handler cannot
 * take a runner command from the other side without a change of the list of that side.
 */
export const ownedRunnerCommandHandlers =
  <Owned extends RunnerCommandName>() =>
  <Handlers extends object>(handlers: Handlers & OwnedRunnerCommandsCheck<Handlers, Owned>) =>
    handlers;
