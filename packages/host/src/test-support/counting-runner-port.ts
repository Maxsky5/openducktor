import type { RunnerLinkPort } from "../ports/runner-port";

/**
 * Wraps the runner link of a server, and records each round trip to the runner: the name of each
 * operation, and `relay:<command>` for each relayed client command. A remote runner pays one network
 * round trip for each.
 */
export const countRunnerOperations = (link: Pick<RunnerLinkPort, "runner" | "relayCommand">) => {
  const operations: string[] = [];
  return {
    runner: {
      ...link.runner,
      invoke: (name, input, options) => {
        operations.push(name);
        return link.runner.invoke(name, input, options);
      },
    } satisfies RunnerLinkPort["runner"],
    relayCommand: ((command, args) => {
      operations.push(`relay:${command}`);
      return link.relayCommand(command, args);
    }) satisfies RunnerLinkPort["relayCommand"],
    operations,
  };
};
