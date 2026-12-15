import { RUNNER_OPERATIONS, SERVER_REQUESTS } from "@openducktor/contracts/runner-link";
import { createInMemoryLinkTransport } from "../../../infrastructure/runner-link/in-memory-link-transport";
import { openRunnerLinkEnd } from "../../../infrastructure/runner-link/runner-end";
import { openServerLinkEnd } from "../../../infrastructure/runner-link/server-end";
import { decodeRunnerLinkError } from "../../../interface/runner-link/runner-link-error-codec";
import {
  callOperation,
  requestOverLink,
} from "../../../interface/runner-link/runner-link-operations";
import type {
  RunnerLinkResponder,
  RunnerLinkServerSide,
} from "../../../ports/runner-link-channel-port";
import type { RunnerLinkPort } from "../../../ports/runner-port";
import type { ServerLinkPort } from "../../../ports/server-request-port";

export type EmbeddedRunnerLink = {
  /** What the server uses of the link. */
  serverEnd: RunnerLinkPort;
  /** What the runner uses of the link. */
  runnerEnd: ServerLinkPort;
  close(): void;
};

/**
 * Connects the server and the embedded runner of one host process. Both ends use the runner
 * protocol over an in-memory transport, so the solo host runs the same code path as a remote
 * runner. Each end reads the results of the other end with their schemas and the failures as the
 * typed errors of the other end. The handlers are read at each request, so each core can bind
 * them after the link opens.
 */
export const openEmbeddedRunnerLink = async ({
  runnerId,
  appVersion,
  runnerSide,
  serverSide,
  reportFailure,
}: {
  runnerId: string;
  appVersion: string;
  /** Runs the runner operations and the relayed client commands of the server. */
  runnerSide: () => RunnerLinkResponder;
  serverSide: () => RunnerLinkServerSide;
  reportFailure(cause: unknown): void;
}): Promise<EmbeddedRunnerLink> => {
  const [serverTransport, runnerTransport] = createInMemoryLinkTransport();
  const [server, runner] = await Promise.all([
    openServerLinkEnd(serverTransport, serverSide, reportFailure),
    openRunnerLinkEnd(runnerTransport, { runnerId, appVersion }, runnerSide, reportFailure),
  ]);
  return {
    serverEnd: {
      capabilities: server.capabilities,
      runner: {
        runnerId: server.runnerId,
        invoke: (name, input, options) =>
          callOperation(RUNNER_OPERATIONS, server.requester, name, input, options?.onEvent),
        readError: decodeRunnerLinkError,
      },
      relayCommand: (command, args) =>
        requestOverLink(server.requester, { method: "invoke", command, args }),
      awaitJournalApplied: server.awaitJournalApplied,
    },
    runnerEnd: {
      server: {
        request: (name, input, options) =>
          callOperation(SERVER_REQUESTS, runner.requester, name, input, options?.onEvent),
      },
      publishHostEvent: runner.publishHostEvent,
      batchHostEvents: runner.batchHostEvents,
      journal: runner.journal,
    },
    close: () => {
      server.close();
      runner.close();
    },
  };
};
