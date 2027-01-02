import { HOST_CHANNEL_SILENCE_LIMIT_MS } from "@openducktor/contracts";
import { HostChannelRequestError } from "@openducktor/contracts/channel";
import { Effect } from "effect";
import {
  HostOperationError,
  toHostOperationError,
  type HostOperationErrorAggregate,
} from "../../../effect/host-errors";
import { openRunnerLinkEnd } from "../../../infrastructure/runner-link/runner-end";
import type { RunnerSessionJournal } from "../../../infrastructure/runner-link/runner-session-journal";
import {
  RunnerConnectionError,
  type RunnerBinding,
  type RunnerConnectorPort,
} from "../../../ports/runner-connector-port";
import type { ServerLinkPort } from "../../../ports/server-request-port";
import { runnerLinkPort } from "../shared/embedded-runner-link";
import type { NodeRunnerCore } from "./create-node-runner-core";

/** The runner owns one journal and all machine services for the life of the process. */
export const createStandaloneLink = ({
  connector,
  browserVideo,
  registration,
  instanceId,
  appVersion,
  durable,
  status,
  report,
}: {
  connector: RunnerConnectorPort;
  browserVideo: boolean;
  registration: { binding: RunnerBinding; credential: string; runnerId: string };
  instanceId: string;
  appVersion: string;
  durable: RunnerSessionJournal;
  status(message: string): void;
  report(error: HostOperationErrorAggregate): Effect.Effect<void>;
}) => {
  const { binding, credential, runnerId } = registration;
  let displayName: string | undefined;
  let connection = { online: false };
  let active: ServerLinkPort | undefined;
  let serverSupports: ServerLinkPort["serverSupports"] = () => false;
  let batch: { target: ServerLinkPort | undefined; count: number } | undefined;
  // Offline appends are durable. A peer without replay gets its own link-relative journal.
  const journal = () => (active ? active.journal : durable.journal);
  const link: ServerLinkPort = {
    get connection() {
      return connection;
    },
    get displayName() {
      return displayName;
    },
    journal: {
      append: (fact) => Effect.suspend(() => journal().append(fact)),
      lastCursor: () => Effect.suspend(() => journal().lastCursor()),
      seal: () => Effect.suspend(() => journal().seal()),
    },
    server: {
      request: (name, input, options) =>
        Effect.suspend(() =>
          active
            ? active.server.request(name, input, options)
            : Effect.fail(
                new HostOperationError({
                  operation: name,
                  message: "The server is disconnected. Reconnect before using this tool.",
                }),
              ),
        ),
    },
    serverSupports: (capability) => serverSupports(capability),
    publishHostEvent: (envelope) => {
      if (!batch || batch.target === active) active?.publishHostEvent(envelope);
    },
    batchHostEvents: (publication) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          batch ??= { target: active, count: 0 };
          batch.count++;
          return batch.target;
        }),
        (target) => (target ? target.batchHostEvents(publication) : publication),
        () =>
          Effect.sync(() => {
            if (batch && --batch.count === 0) batch = undefined;
          }),
      ),
  };
  const run = (runner: Pick<NodeRunnerCore, "responder" | "disconnect">) =>
    Effect.gen(function* () {
      let backoff = 500;
      const session = Effect.acquireUseRelease(
        Effect.interruptible(connector.connect(binding, credential)),
        (transport) =>
          Effect.gen(function* () {
            const closed = Promise.withResolvers<unknown>();
            const peer = {
              browserVideo,
              runnerId,
              appVersion,
              instanceId,
              serverId: binding.serverId,
              platform: process.platform,
            };
            const opened = yield* Effect.tryPromise({
              try: () =>
                openRunnerLinkEnd(
                  transport,
                  peer,
                  () => runner.responder,
                  (cause) => {
                    Effect.runFork(report(toHostOperationError(cause, "runner.link")));
                  },
                  {
                    durable,
                    // A link that cannot replay would otherwise reconnect without a pause.
                    onReplayed: () => {
                      backoff = 500;
                    },
                    onClose: (cause) => {
                      active = undefined;
                      if (cause instanceof RunnerConnectionError && !cause.retryable)
                        connection = { online: false };
                      else connection.online = false;
                      closed.resolve(cause);
                    },
                  },
                ),
              catch: (cause) =>
                cause instanceof RunnerConnectionError
                  ? cause
                  : new RunnerConnectionError({
                      retryable: false,
                      message:
                        cause instanceof HostChannelRequestError
                          ? cause.message
                          : "The runner handshake failed. Verify the server ID and runner protocol.",
                    }),
            }).pipe(
              Effect.timeoutOrElse({
                duration: HOST_CHANNEL_SILENCE_LIMIT_MS,
                orElse: () =>
                  Effect.fail(
                    new RunnerConnectionError({
                      retryable: true,
                      message: "Timed out waiting for the server welcome.",
                    }),
                  ),
              }),
            );
            if (transport.isClosed()) return;
            displayName = opened.welcome.displayName;
            active = runnerLinkPort(opened);
            connection = { online: true };
            serverSupports = active.serverSupports;
            yield* Effect.tryPromise({
              try: opened.startJournal,
              catch: (cause) =>
                new RunnerConnectionError({
                  retryable: false,
                  message: toHostOperationError(cause, "journal.start").message,
                }),
            });
            status(`Runner ${runnerId} connected to ${binding.serverUrl}.`);
            const reason = yield* Effect.promise(() => closed.promise);
            if (reason instanceof RunnerConnectionError && !reason.retryable) return yield* reason;
          }),
        (transport) =>
          Effect.sync(() => {
            active = undefined;
            connection.online = false;
            transport.close(new Error("The runner connection ended."));
          }).pipe(Effect.andThen(runner.disconnect())),
      );
      for (;;) {
        const result = yield* Effect.result(session);
        if (result._tag === "Failure" && !result.failure.retryable) {
          connection = { online: false };
          return yield* result.failure;
        }
        const reason =
          result._tag === "Failure" ? result.failure.message : "The connection closed.";
        status(`${reason} Reconnecting in ${backoff / 1000} seconds.`);
        yield* Effect.sleep(backoff);
        backoff = Math.min(backoff * 2, 15_000);
      }
    });
  return { link, run };
};
