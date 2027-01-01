import { randomUUID } from "node:crypto";
import { HOST_CHANNEL_SILENCE_LIMIT_MS, type RemoteAccessState } from "@openducktor/contracts";
import { Effect } from "effect";
import type { RunnerRegistry } from "../../application/runners/runner-registry";
import {
  HostOperationError,
  toHostOperationError,
  type HostOperationErrorAggregate,
  type HostError,
} from "../../effect/host-errors";
import { openServerLinkEnd } from "../../infrastructure/runner-link/server-end";
import type { SessionFactCommitPort } from "../../ports/journal-store-port";
import type { LinkTransportEnd } from "../../ports/link-transport-port";
import type { RunnerConnection, RunnerManagementPort } from "../../ports/runner-registry-port";
import type {
  RemoteRunnerAuthority,
  RunnerRegistrationPort,
} from "../../ports/runner-registration-port";
import type { RunnerLinkServerSide } from "../../ports/runner-link-channel-port";
import { serverLinkPort } from "./shared/embedded-runner-link";
import { lateBound } from "./shared/late-bound";

export type RunnerSocketAdmission = {
  open(transport: LinkTransportEnd): void;
  check(): Effect.Effect<void, Error>;
};
export type LocalPairing = {
  startPairing(): Effect.Effect<RemoteAccessState, Error>;
  stopPairing(): Effect.Effect<RemoteAccessState, Error>;
};
export type RunnerNetwork = {
  serverId: string;
  listen(
    serverUrl: string,
    report: Parameters<typeof openServerLinkEnd>[2],
    pairing?: LocalPairing,
  ): {
    close(): void;
    redeem: RunnerManagementPort["redeem"];
    admit(credential: string): Effect.Effect<RunnerSocketAdmission, HostError>;
  };
};
export type ServerSide = {
  side: RunnerLinkServerSide;
  closeHostEvents(): void;
  flushEvents(): Effect.Effect<void>;
};

/** Hold the single welcome until the link owns its registry slot and its reverse handlers. */
const holdWelcome = (transport: LinkTransportEnd) => {
  let waiting = true;
  let received = false;
  let welcome: Uint8Array | undefined;
  const gated: LinkTransportEnd = {
    ...transport,
    send(frame) {
      if (!waiting) return transport.send(frame);
      if (welcome) return false;
      welcome = frame;
      return true;
    },
    open(receiver) {
      transport.open({
        ...receiver,
        onFrame(frame) {
          if (received && waiting)
            return transport.close(
              new Error("Wait for the runner welcome before sending another frame."),
            );
          received = true;
          receiver.onFrame(frame);
        },
      });
    },
  };
  return {
    gated,
    release() {
      waiting = false;
      if (welcome && !transport.send(welcome))
        transport.close(new Error("Could not send the runner welcome."));
      welcome = undefined;
    },
  };
};

export const createRunnerNetwork = (deps: {
  serverId: string;
  runners: RunnerRegistry;
  store: Pick<RunnerRegistrationPort, "authenticate" | "authorize">;
  journal: Pick<SessionFactCommitPort, "applied">;
  pairing(value: LocalPairing | undefined): void;
  createSide(
    connection: RunnerConnection,
    reportFailure: (error: HostOperationErrorAggregate) => Effect.Effect<void>,
  ): ServerSide;
  recover(
    connection: RunnerConnection,
    flushEvents: ServerSide["flushEvents"],
  ): Effect.Effect<void, HostError>;
}): RunnerNetwork => {
  const { serverId, runners, store, journal } = deps;
  return {
    serverId,
    listen(serverUrl, report, pairing) {
      const reportFailure = (error: HostOperationErrorAggregate) =>
        Effect.sync(() => report(error));
      deps.pairing(pairing);
      let closed = false;
      const sockets = new Set<LinkTransportEnd>();
      runners.setEndpoint(serverUrl);
      const disabled = () =>
        new HostOperationError({
          operation: "runner.admission",
          message: "Remote access is disabled.",
        });
      const open = (
        authority: RemoteRunnerAuthority,
        appliedCursor: number,
        transport: LinkTransportEnd,
        stalled: (cause: Error) => void,
      ) => {
        const { runnerId } = authority;
        if (closed) return transport.close(disabled());
        sockets.add(transport);
        const timeout = setTimeout(
          () => transport.close(new Error("The runner did not complete its handshake.")),
          HOST_CHANNEL_SILENCE_LIMIT_MS,
        );
        timeout.unref();
        const side = lateBound<ServerSide>("The server has not admitted this runner.");
        let connection: RunnerConnection | undefined;
        let bound: ServerSide | undefined;
        const detach = () => {
          clearTimeout(timeout);
          sockets.delete(transport);
          bound?.closeHostEvents();
          if (connection)
            Effect.runFork(
              runners
                .detached(connection)
                .pipe(
                  Effect.catch((cause) =>
                    reportFailure(toHostOperationError(cause, "runner.disconnect")),
                  ),
                ),
            );
        };
        const recoveryFault = (cause: Error) => {
          if (!connection || transport.isClosed() || !runners.registry.isCurrent(connection))
            return;
          bound?.closeHostEvents();
          // Keep the cause visible until the next heartbeat check ends the unusable link. The runner
          // then reconnects with its backoff and replays from the committed cursor.
          stalled(cause);
          Effect.runFork(
            runners
              .setStatus(connection, "recovering", cause.message)
              .pipe(
                Effect.catch((error) =>
                  reportFailure(toHostOperationError(error, "runner.recovery")),
                ),
              ),
          );
        };
        const { gated, release } = holdWelcome(transport);
        const connect = async () => {
          const link = await openServerLinkEnd(gated, () => side.get().side, report, {
            admission: { serverId, runnerId, appliedCursor, displayName: authority.displayName },
            readCommitted: () => journal.applied(runnerId),
            onClose: detach,
            onRecoveryFault: recoveryFault,
          }).catch((cause) => {
            release();
            throw cause;
          });
          if (transport.isClosed()) return;
          connection = {
            authority,
            instanceId: link.hello.instanceId ?? randomUUID(),
            capabilities: link.welcome.optionalCapabilities,
            link: serverLinkPort(link),
            close: link.close,
            advanceCommitted: link.advanceCommitted,
          };
          bound = side.bind(deps.createSide(connection, reportFailure));
          await Effect.runPromise(
            runners.attach(connection, {
              platform: link.hello.platform ?? null,
              appVersion: link.hello.appVersion,
            }),
          );
          if (transport.isClosed()) return detach();
          clearTimeout(timeout);
          release();
          await Effect.runPromise(
            deps.recover(connection, bound.flushEvents).pipe(
              Effect.catch((cause) =>
                Effect.sync(() => {
                  if (!transport.isClosed()) {
                    report(cause);
                    recoveryFault(cause);
                  }
                }),
              ),
            ),
          );
        };
        void connect().catch((cause) => {
          if (transport.isClosed()) return;
          report(cause);
          transport.close(cause);
        });
      };
      return {
        close() {
          if (closed) return;
          closed = true;
          deps.pairing(undefined);
          runners.setEndpoint(null);
          for (const socket of sockets) socket.close(disabled());
          sockets.clear();
        },
        redeem: (token, registration) =>
          Effect.suspend(() =>
            closed ? Effect.fail(disabled()) : runners.api.redeem(token, registration),
          ),
        admit: (credential) =>
          Effect.gen(function* () {
            const authority = yield* store.authenticate(credential);
            const appliedCursor = yield* journal.applied(authority.runnerId);
            if (closed) return yield* disabled();
            let fault: Error | undefined;
            return {
              check: () => (fault ? Effect.fail(fault) : store.authorize(authority)),
              open: (transport: LinkTransportEnd) =>
                open(authority, appliedCursor, transport, (cause) => {
                  fault = cause;
                }),
            };
          }),
      };
    },
  };
};
