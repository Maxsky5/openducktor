import { RUNNER_CAPABILITIES } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { createServerRunnerPorts } from "../adapters/runner-link/server-side/remote-runner-ports";
import type { NodeRunnerMachinePorts } from "../composition/node/runner/node-runner-machine-ports";
import { decodeRunnerLinkError } from "../interface/runner-link/runner-link-error-codec";
import { openRunnerCoreLink, type RunnerCoreLink } from "./runner-core-link";
import { createTestRunnerConnection, serviceOnTestRunner } from "./test-runner";

const openLinks: Promise<RunnerCoreLink>[] = [];

/**
 * The remote runner ports of a test server over the link of a test runner core with `machine`.
 * The link opens in the background, and each runner call waits for it.
 */
export const createTestRunnerPorts = (
  machine: Partial<NodeRunnerMachinePorts>,
  serverRequests?: Parameters<typeof openRunnerCoreLink>[2],
) => {
  const opened = openRunnerCoreLink(machine, undefined, serverRequests);
  openLinks.push(opened);
  const link = Effect.promise(() => opened);
  const ports = createServerRunnerPorts({
    runner: {
      invoke: (name, input, options) =>
        link.pipe(Effect.flatMap(({ runner }) => runner.invoke(name, input, options))),
      readError: decodeRunnerLinkError,
    },
    relayCommand: (command, args) =>
      link.pipe(Effect.flatMap(({ relayCommand }) => relayCommand(command, args))),
    awaitJournalApplied: (cursor) =>
      link.pipe(Effect.flatMap(({ awaitJournalApplied }) => awaitJournalApplied(cursor))),
  });
  // These ports read the capabilities of the selected runner. The test runner core serves them all.
  const connection = { ...createTestRunnerConnection(), capabilities: RUNNER_CAPABILITIES };
  return {
    ...ports,
    sessionFolders: serviceOnTestRunner(ports.sessionFolders, connection),
    worktreeStart: serviceOnTestRunner(ports.worktreeStart, connection),
    sessionWorktrees: serviceOnTestRunner(ports.sessionWorktrees, connection),
  };
};

/** Closes the links of `createTestRunnerPorts`. */
export const closeTestRunnerLinks = async () => {
  for (const opened of openLinks.splice(0)) (await opened).close();
};
