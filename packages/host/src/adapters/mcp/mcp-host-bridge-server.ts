import type { McpRequestObserver } from "@openducktor/mcp-server";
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
  toHostOperationError,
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
  /** Closes the bridge and returns its URL, or null when no bridge runs. */
  close(): Effect.Effect<string | null, HostOperationErrorAggregate>;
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
  observe?: McpRequestObserver;
};

type StartedMcpHostBridge = {
  baseUrl: string;
  discovery: McpBridgeDiscoveryFile;
  server: BridgeHttpServer;
};

const tcpAddressSchema = z.object({ port: z.number() }).passthrough();

const listen = (server: Server): Effect.Effect<number, HostOperationErrorAggregate> =>
  Effect.callback((resume) => {
    const onError = (error: Error) =>
      resume(Effect.fail(toHostOperationError(error, "mcpHostBridge.listen")));
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      const address = tcpAddressSchema.safeParse(server.address());
      resume(
        address.success
          ? Effect.succeed(address.data.port)
          : Effect.fail(
              new HostOperationError({
                operation: "mcpHostBridge.listen",
                message: "Failed to bind MCP host bridge on 127.0.0.1.",
              }),
            ),
      );
    });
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
  Effect.callback((resume) => {
    server.close((error) =>
      resume(
        error ? Effect.fail(toHostOperationError(error, "mcpHostBridge.closeServer")) : Effect.void,
      ),
    );
    endConnectionsAfterAnswers();
  });

export const createMcpHostBridgeServer = ({
  bridgeService,
  workflowsService,
  discoveryPath,
  workspaceSettingsService,
  onStatusChanged,
  token = randomUUID(),
  observe,
}: CreateMcpHostBridgeServerInput): McpHostBridgeServer => {
  const respond = createBridgeResponder(bridgeService, workflowsService, token);
  const handleBridgeRequest = createBridgeRequestHandler(respond);
  const handleMcpRequest = createMcpHttpHandler(respond, token, observe);
  let running: StartedMcpHostBridge | null = null;
  /** Gives the base URL to every caller that waits for the current startup. */
  let startupFlight: Deferred.Deferred<string, HostOperationErrorAggregate> | null = null;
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
        writeMcpBridgeDiscoveryFile(discoveryPath, discovery),
      );
      if (publishResult._tag === "Failure") {
        const closeResult = yield* Effect.result(closeServer(nextServer));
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
        server: nextServer,
      };
    });

  const ensureStarted = (): Effect.Effect<string, HostOperationErrorAggregate> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if (running) {
          return running.baseUrl;
        }
        if (startupFlight) {
          return yield* restore(Deferred.await(startupFlight));
        }
        if (startupFailure !== null) {
          return yield* new HostOperationError({
            operation: "mcpHostBridgeServer.ensureStarted",
            message: startupFailureMessage(startupFailure),
          });
        }

        const flight = Deferred.makeUnsafe<string, HostOperationErrorAggregate>();
        startupFlight = flight;
        yield* Effect.forkDetach(
          Effect.gen(function* () {
            const exit = yield* Effect.exit(startBridge());
            if (Exit.isFailure(exit)) {
              startupFailure = causeMessage(exit.cause);
              changeStatus({
                state: "failed",
                hostUrl: null,
                failure: startupFailureMessage(startupFailure),
              });
            } else {
              running = exit.value;
              changeStatus({ state: "ready", hostUrl: running.baseUrl, failure: null });
            }
            yield* Deferred.done(
              flight,
              Exit.map(exit, (started) => started.baseUrl),
            );
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                startupFlight = null;
              }),
            ),
          ),
        );
        return yield* restore(Deferred.await(flight));
      }),
    );

  return {
    ensureConnection(input) {
      return Effect.gen(function* () {
        const repoConfig = yield* workspaceSettingsService
          .getLocalRepoConfig(input.workspaceId)
          .pipe(
            Effect.mapError((cause) =>
              toHostOperationError(cause, "mcpHostBridge.getLocalRepoConfig"),
            ),
          );
        const hostUrl = yield* ensureStarted();
        return {
          workspaceId: repoConfig.workspaceId,
          hostUrl,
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
          yield* Effect.result(Deferred.await(startupFlight));
        }
        const current = running;
        running = null;
        if (current) {
          yield* closeServer(current.server);
          yield* removeMcpBridgeDiscoveryFile(discoveryPath, current.discovery).pipe(
            Effect.mapError((cause) =>
              toHostOperationError(cause, "mcpHostBridge.removeDiscoveryFile"),
            ),
          );
          return current.baseUrl;
        }
        return null;
      });
    },
  };
};
