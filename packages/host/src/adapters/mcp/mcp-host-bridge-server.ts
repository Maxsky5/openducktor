import { randomUUID } from "node:crypto";
import { createServer, type RequestListener, type Server } from "node:http";
import { type HostMcpBridgeStatus } from "@openducktor/contracts";
import { Deferred, Effect, Exit } from "effect";
import { z } from "zod";
import type { WorkspaceSettingsService } from "../../application/workspaces/workspace-settings-service";
import {
  causeMessage,
  HostOperationError,
  type HostOperationErrorAggregate,
} from "../../effect/host-errors";
import { createMcpHttpHandler, MCP_HTTP_PATH } from "./mcp-http-endpoint";
import type { OpenDucktorMcpBridgeConnection } from "./openducktor-mcp-environment";
import {
  type McpBridgeDiscoveryFile,
  removeMcpBridgeDiscoveryFile,
  writeMcpBridgeDiscoveryFile,
} from "./mcp-bridge-discovery-file";
import {
  createBridgeRequestHandler,
  createBridgeResponder,
  type McpHostBridgeService,
  type McpHostWorkflowsService,
} from "./mcp-host-bridge-request-handler";
import { toMcpHostBridgeError } from "../../application/mcp/mcp-host-bridge-errors";

type McpHostBridgeConnectionInput = {
  workspaceId: string;
};

export type McpHostBridgeServer = {
  ensureConnection(
    input: McpHostBridgeConnectionInput,
  ): Effect.Effect<OpenDucktorMcpBridgeConnection, HostOperationErrorAggregate>;
  ensureExternalDiscoveryReady(): Effect.Effect<void, HostOperationErrorAggregate>;
  /** The current bridge state. The host starts the bridge; reading the status never starts it. */
  status(): HostMcpBridgeStatus;
  close(): Effect.Effect<McpHostBridgeCloseResult, HostOperationErrorAggregate>;
};

type McpHostBridgeCloseResult = {
  baseUrl: string | null;
  closed: boolean;
};

export type CreateMcpHostBridgeServerInput = {
  bridgeService: McpHostBridgeService;
  /** The host side of the `openducktor_workflows` server. */
  workflowsService: McpHostWorkflowsService;
  discoveryPath: string;
  /** Checks that a workspace exists before a runtime gets the bridge connection for it. */
  workspaceSettingsService: Pick<WorkspaceSettingsService, "getLocalRepoConfig">;
  /** Receives each status change, so clients see it without reading again. */
  onStatusChanged: (status: HostMcpBridgeStatus) => void;
  token?: string;
};

type StartedMcpHostBridge = {
  baseUrl: string;
  discovery: McpBridgeDiscoveryFile;
  port: number;
  server: BridgeHttpServer;
};

type McpHostBridgeStartup = {
  deferred: Deferred.Deferred<{ baseUrl: string; port: number }, HostOperationErrorAggregate>;
};

const tcpAddressSchema = z.object({ port: z.number() }).passthrough();

const listen = (server: Server): Effect.Effect<number, HostOperationErrorAggregate> =>
  Effect.callback<number, HostOperationErrorAggregate>((resume, signal) => {
    let settled = false;
    const finish = (effect: Effect.Effect<number, HostOperationErrorAggregate>): void => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener("abort", abort);
      server.off("error", onError);
      resume(effect);
    };
    const closeThenFinish = (effect: Effect.Effect<number, HostOperationErrorAggregate>): void => {
      if (!server.listening) {
        finish(effect);
        return;
      }
      server.close((error) => {
        if (error) {
          finish(Effect.fail(toMcpHostBridgeError(error, "mcpHostBridge.listen.close")));
          return;
        }
        finish(effect);
      });
    };
    const abort = () =>
      closeThenFinish(
        Effect.fail(
          new HostOperationError({
            operation: "mcpHostBridge.listen",
            message: "MCP host bridge listen was aborted.",
          }),
        ),
      );
    const onError = (error: Error) =>
      finish(Effect.fail(toMcpHostBridgeError(error, "mcpHostBridge.listen")));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    server.once("error", onError);
    try {
      server.listen(0, "127.0.0.1", () => {
        const address = tcpAddressSchema.safeParse(server.address());
        if (!address.success) {
          closeThenFinish(
            Effect.fail(
              new HostOperationError({
                operation: "mcpHostBridge.listen",
                message: "Failed to bind MCP host bridge on 127.0.0.1.",
              }),
            ),
          );
          return;
        }
        finish(Effect.succeed(address.data.port));
      });
    } catch (error) {
      finish(Effect.fail(toMcpHostBridgeError(error, "mcpHostBridge.listen")));
    }
  });

type BridgeHttpServer = {
  readonly server: Server;
  /** Ends each connection of a closed server when the last open answer is complete. */
  readonly endConnectionsAfterAnswers: () => void;
};

/**
 * A server that keeps the connections of its clients while it runs. A host that closes an idle one
 * can lose the call that a runtime sends at the same moment. `server.close()` ends only the
 * connections that are idle at that moment, so the host must end the other ones itself.
 */
const createBridgeHttpServer = (listener: RequestListener): BridgeHttpServer => {
  const server = createServer(listener);
  server.keepAliveTimeout = 0;
  let openAnswers = 0;
  const endConnectionsAfterAnswers = () => {
    if (openAnswers === 0 && !server.listening) server.closeAllConnections();
  };
  server.on("request", (_, response) => {
    openAnswers += 1;
    response.once("close", () => {
      openAnswers -= 1;
      endConnectionsAfterAnswers();
    });
  });
  return { server, endConnectionsAfterAnswers };
};

const closeServer = ({
  server,
  endConnectionsAfterAnswers,
}: BridgeHttpServer): Effect.Effect<void, HostOperationErrorAggregate> =>
  Effect.callback<void, HostOperationErrorAggregate>((resume, signal) => {
    let settled = false;
    const finish = (effect: Effect.Effect<void, HostOperationErrorAggregate>): void => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener("abort", abort);
      resume(effect);
    };
    const abort = () => finish(Effect.void);
    signal.addEventListener("abort", abort, { once: true });
    server.close((error) => {
      if (error) {
        finish(Effect.fail(toMcpHostBridgeError(error, "mcpHostBridge.closeServer")));
        return;
      }
      finish(Effect.void);
    });
    endConnectionsAfterAnswers();
    if (signal.aborted) {
      abort();
    }
  });

export const createMcpHostBridgeServer = ({
  bridgeService,
  workflowsService,
  discoveryPath,
  workspaceSettingsService,
  onStatusChanged,
  token = randomUUID(),
}: CreateMcpHostBridgeServerInput): McpHostBridgeServer => {
  const respond = createBridgeResponder(bridgeService, workflowsService, token);
  const handleBridgeRequest = createBridgeRequestHandler(respond);
  const handleMcpRequest = createMcpHttpHandler(respond, token);
  let server: BridgeHttpServer | null = null;
  let baseUrl: string | null = null;
  let publishedDiscovery: McpBridgeDiscoveryFile | null = null;
  let startupFlight: McpHostBridgeStartup | null = null;
  /** A failed startup stays failed. Operations that need the bridge report it; none retry it. */
  let startupFailure: string | null = null;
  const startupFailureMessage = (cause: string) =>
    `The OpenDucktor MCP host bridge did not start: ${cause} Fix the cause, then restart OpenDucktor.`;
  let status: HostMcpBridgeStatus = {
    state: "starting",
    hostUrl: null,
    failure: null,
    updatedAt: new Date().toISOString(),
    revision: 0,
  };
  const changeStatus = (change: Pick<HostMcpBridgeStatus, "state" | "hostUrl" | "failure">) => {
    status = {
      ...change,
      updatedAt: new Date().toISOString(),
      revision: status.revision + 1,
    };
    onStatusChanged(status);
  };

  const startBridge = (): Effect.Effect<StartedMcpHostBridge, HostOperationErrorAggregate> =>
    Effect.gen(function* () {
      const nextServer = createBridgeHttpServer((request, response) =>
        (request.url === MCP_HTTP_PATH ? handleMcpRequest : handleBridgeRequest)(request, response),
      );
      const port = yield* listen(nextServer.server);
      const nextBaseUrl = `http://127.0.0.1:${port}`;
      const discovery: McpBridgeDiscoveryFile = {
        hostToken: token,
        hostUrl: nextBaseUrl,
        pid: process.pid,
      };

      const publishResult = yield* Effect.result(
        writeMcpBridgeDiscoveryFile(discoveryPath, discovery).pipe(
          Effect.mapError((cause) =>
            toMcpHostBridgeError(cause, "mcpHostBridge.writeDiscoveryFile"),
          ),
        ),
      );
      if (publishResult._tag === "Failure") {
        const closeResult = yield* Effect.result(
          closeServer(nextServer).pipe(
            Effect.mapError((cause) =>
              toMcpHostBridgeError(cause, "mcpHostBridge.closeUnpublishedServer"),
            ),
          ),
        );
        if (closeResult._tag === "Failure") {
          return yield* Effect.fail(
            new HostOperationError({
              operation: "mcpHostBridgeServer.ensureStarted",
              message: `Failed to publish MCP host bridge discovery file and close the unpublished bridge: ${closeResult.failure.message}`,
              cause: publishResult.failure,
              details: { discoveryPath },
            }),
          );
        }
        return yield* Effect.fail(publishResult.failure);
      }

      return {
        baseUrl: nextBaseUrl,
        discovery,
        port,
        server: nextServer,
      };
    });

  const ensureStarted = (): Effect.Effect<
    { baseUrl: string; port: number },
    HostOperationErrorAggregate
  > =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const reservation = yield* Effect.sync(() => {
          if (baseUrl) {
            return {
              _tag: "ready" as const,
              connection: { baseUrl, port: Number(new URL(baseUrl).port) },
            };
          }
          if (startupFlight) {
            return { _tag: "existing" as const, flight: startupFlight };
          }
          if (startupFailure !== null) {
            return { _tag: "failed" as const, cause: startupFailure };
          }
          const flight: McpHostBridgeStartup = {
            deferred: Deferred.makeUnsafe(),
          };
          startupFlight = flight;
          return { _tag: "created" as const, flight };
        });

        if (reservation._tag === "ready") {
          return reservation.connection;
        }
        if (reservation._tag === "existing") {
          return yield* restore(Deferred.await(reservation.flight.deferred));
        }
        if (reservation._tag === "failed") {
          return yield* new HostOperationError({
            operation: "mcpHostBridgeServer.ensureStarted",
            message: startupFailureMessage(reservation.cause),
          });
        }

        const { flight } = reservation;
        yield* Effect.forkDetach(
          Effect.gen(function* () {
            const exit = yield* Effect.exit(
              Effect.gen(function* () {
                const started = yield* startBridge();
                server = started.server;
                baseUrl = started.baseUrl;
                publishedDiscovery = started.discovery;
                return { baseUrl: started.baseUrl, port: started.port };
              }),
            );
            if (Exit.isFailure(exit)) {
              startupFailure = causeMessage(exit.cause);
              changeStatus({
                state: "failed",
                hostUrl: null,
                failure: startupFailureMessage(startupFailure),
              });
            } else {
              changeStatus({ state: "ready", hostUrl: exit.value.baseUrl, failure: null });
            }
            yield* Deferred.done(flight.deferred, exit);
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (startupFlight === flight) {
                  startupFlight = null;
                }
              }),
            ),
          ),
        );
        return yield* restore(Deferred.await(flight.deferred));
      }),
    );

  return {
    ensureConnection(input) {
      return Effect.gen(function* () {
        const repoConfig = yield* workspaceSettingsService
          .getLocalRepoConfig(input.workspaceId)
          .pipe(
            Effect.mapError((cause) =>
              toMcpHostBridgeError(cause, "mcpHostBridge.getLocalRepoConfig"),
            ),
          );
        const connection = yield* ensureStarted();
        return {
          workspaceId: repoConfig.workspaceId,
          hostUrl: connection.baseUrl,
          hostToken: token,
        };
      });
    },
    ensureExternalDiscoveryReady() {
      return ensureStarted().pipe(Effect.asVoid);
    },
    status: () => status,
    close() {
      return Effect.gen(function* () {
        if (startupFlight) {
          yield* Effect.result(
            Deferred.await(startupFlight.deferred).pipe(
              Effect.mapError((cause) =>
                toMcpHostBridgeError(cause, "mcpHostBridge.awaitStartupBeforeClose"),
              ),
            ),
          );
        }
        const current = server;
        const currentBaseUrl = baseUrl;
        const currentDiscovery = publishedDiscovery;
        server = null;
        baseUrl = null;
        publishedDiscovery = null;
        if (current) {
          yield* closeServer(current);
          if (currentDiscovery !== null) {
            yield* removeMcpBridgeDiscoveryFile(discoveryPath, currentDiscovery).pipe(
              Effect.mapError((cause) =>
                toMcpHostBridgeError(cause, "mcpHostBridge.removeDiscoveryFile"),
              ),
            );
          }
          return { baseUrl: currentBaseUrl, closed: true };
        }
        return { baseUrl: null, closed: false };
      });
    },
  };
};
