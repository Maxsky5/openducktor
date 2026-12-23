import {
  RUNNER_BRANCH_INCLUDED_CAPABILITY,
  RUNNER_SESSION_LEFTOVER_CAPABILITY,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { createServerRunnerPorts } from "../adapters/runner-link/server-side/remote-runner-ports";
import type { NodeRunnerMachinePorts } from "../composition/node/runner/create-node-runner-core";
import { decodeRunnerLinkError } from "../interface/runner-link/runner-link-error-codec";
import { openRunnerCoreLink, type RunnerCoreLink } from "./runner-core-link";
import { TEST_RUNNER_ID } from "./runner-id";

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
  return createServerRunnerPorts({
    capabilities: new Set([RUNNER_BRANCH_INCLUDED_CAPABILITY, RUNNER_SESSION_LEFTOVER_CAPABILITY]),
    runner: {
      runnerId: TEST_RUNNER_ID,
      invoke: (name, input, options) =>
        link.pipe(Effect.flatMap(({ runner }) => runner.invoke(name, input, options))),
      readError: decodeRunnerLinkError,
    },
    relayCommand: (command, args) =>
      link.pipe(Effect.flatMap(({ relayCommand }) => relayCommand(command, args))),
    awaitJournalApplied: (cursor) =>
      link.pipe(Effect.flatMap(({ awaitJournalApplied }) => awaitJournalApplied(cursor))),
  });
};

/** Closes the links of `createTestRunnerPorts`. */
export const closeTestRunnerLinks = async () => {
  for (const opened of openLinks.splice(0)) (await opened).close();
};
