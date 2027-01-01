import { createStreamExchange } from "../../../interface/runner-link/server/stream-exchange";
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
import { Effect } from "effect";
import type { LinkAdmission } from "../../../infrastructure/runner-link/runner-link-handshake";
import type { RunnerSessionJournal } from "../../../infrastructure/runner-link/runner-session-journal";
import { toHostOperationError, type HostError } from "../../../effect/host-errors";

export type EmbeddedRunnerLink = {
  /** What the server uses of the link. */
  serverEnd: RunnerLinkPort;
  capabilities: readonly string[];
  startJournal(): Promise<void>;
  advanceCommitted(cursor: number): void;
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
  browserVideo = false,
  runnerId,
  appVersion,
  runnerSide,
  serverSide,
  recovery,
  reportFailure,
}: {
  runnerId: string;
  browserVideo?: boolean;
  recovery?: {
    admission: LinkAdmission;
    durable: RunnerSessionJournal;
    readCommitted(): Effect.Effect<number, HostError>;
    /**
     * The journal stopped at its committed cursor. The link has no reconnect, so it stays open for
     * the shutdown phases. The caller must refuse other work until a restart replays the facts.
     */
    onRecoveryFault?(cause: Error): void;
  };
  appVersion: string;
  /** Runs the runner operations and the relayed client commands of the server. */
  runnerSide: () => RunnerLinkResponder;
  serverSide: () => RunnerLinkServerSide;
  reportFailure(cause: unknown): void;
}): Promise<EmbeddedRunnerLink> => {
  const [serverTransport, runnerTransport] = createInMemoryLinkTransport();
  // The journal starts after both ends opened, so it always finds the server end.
  let failJournal: ((cause: Error) => void) | undefined;
  let advanceServer: ((cursor: number) => void) | undefined;
  const [server, runner] = await Promise.all([
    openServerLinkEnd(serverTransport, serverSide, reportFailure, recovery),
    openRunnerLinkEnd(
      runnerTransport,
      { runnerId, appVersion, platform: process.platform, browserVideo },
      runnerSide,
      reportFailure,
      recovery
        ? {
            durable: recovery.durable,
            // The runner end skips the facts that another host on this root committed and pruned.
            // The server end never receives them, so it must not wait for them.
            sharedCursor: () =>
              recovery
                .readCommitted()
                .pipe(Effect.tap((cursor) => Effect.sync(() => advanceServer?.(cursor)))),
            onJournalFault: (cause) => failJournal?.(toHostOperationError(cause, "journal.replay")),
          }
        : undefined,
    ),
  ]);
  failJournal = server.failJournal;
  advanceServer = server.advanceCommitted;
  return {
    serverEnd: serverLinkPort(server),
    capabilities: runner.welcome.optionalCapabilities,
    runnerEnd: runnerLinkPort(runner),
    startJournal: runner.startJournal,
    advanceCommitted: server.advanceCommitted,
    close: () => {
      server.close();
      runner.close();
    },
  };
};

export const serverLinkPort = (
  server: Awaited<ReturnType<typeof openServerLinkEnd>>,
): RunnerLinkPort => ({
  exchange: createStreamExchange(server),
  runner: {
    runnerId: server.runnerId,
    invoke: (name, input, options) =>
      callOperation(RUNNER_OPERATIONS, server.requester, name, input, options?.onEvent),
    readError: decodeRunnerLinkError,
  },
  relayCommand: (command, args) =>
    requestOverLink(server.requester, { method: "invoke", command, args }),
  awaitJournalApplied: server.awaitJournalApplied,
});
export const runnerLinkPort = (
  runner: Awaited<ReturnType<typeof openRunnerLinkEnd>>,
): ServerLinkPort => ({
  server: {
    request: (name, input, options) =>
      callOperation(
        SERVER_REQUESTS,
        runner.requester,
        name,
        input,
        options?.onEvent,
        options?.onSend,
      ),
  },
  serverSupports: (capability) => runner.welcome.optionalCapabilities.includes(capability),
  publishHostEvent: runner.publishHostEvent,
  batchHostEvents: runner.batchHostEvents,
  journal: runner.journal,
});
