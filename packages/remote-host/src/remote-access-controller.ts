import {
  REMOTE_CONNECTION_HEADER,
  REMOTE_SOCKET_CONNECTION_PREFIX,
  REMOTE_SOCKET_AUTHORIZATION_PREFIX,
  remoteAccessEnableInputSchema,
  serverAccessEnableInputSchema,
  type RemoteAccessEnableInput,
  type RemoteAccessConfiguration,
  type RemoteAccessNetwork,
  type RemoteAccessState,
  failedRemoteAccessState,
  type RemotePairingStartInput,
} from "@openducktor/contracts";
import {
  createSerialLane,
  type RemoteApprovalStore,
  type RemoteApprovalStoreError,
} from "@openducktor/host";
import { Effect, PubSub, Stream } from "effect";
import os from "node:os";
import { RemoteAccessError, createRemoteAdmission, remoteDisabled } from "./remote-admission";
import { createRemoteWorkInterface, type RemoteHostServices } from "./remote-work-interface";
import { startNodeFetchServer, type NodeFetchServer } from "./node-fetch-server";
import { hostWebSocketHandler, type HostWebSocketData } from "./host-websocket-handler";
import { stripMountPath } from "./request-path";
import type { WebLogger } from "./logger";

export { RemoteAccessError };
export type RemoteAccessController = {
  readState(): Effect.Effect<RemoteAccessState>;
  readNetworks(): Effect.Effect<RemoteAccessNetwork[], RemoteAccessError>;
  enable(input: RemoteAccessEnableInput): Effect.Effect<RemoteAccessState, RemoteAccessError>;
  disable(): Effect.Effect<RemoteAccessState, RemoteAccessError>;
  revokeClient(clientId: string): Effect.Effect<RemoteAccessState, RemoteAccessError>;
  /**
   * Opens a pairing window with a new single-use code. A renewal of an expired code keeps the count
   * of wrong codes.
   */
  startPairing(
    options?: RemotePairingStartInput,
  ): Effect.Effect<RemoteAccessState, RemoteAccessError>;
  /** Closes the open pairing window, if any. */
  stopPairing(): Effect.Effect<RemoteAccessState>;
  readonly states: Stream.Stream<RemoteAccessState>;
  close(): Effect.Effect<void, RemoteAccessError>;
  handleSharedRequest(
    request: Request,
    server: NodeFetchServer<HostWebSocketData>,
  ): Promise<Response | undefined> | null;
};
/** The configuration of a listener on `port`. The default public address uses that port. */
export const remoteAccessConfiguration = (
  input: RemoteAccessEnableInput,
  port: number,
): RemoteAccessConfiguration => {
  const host =
    input.listenHost.includes(":") && !input.listenHost.startsWith("[")
      ? `[${input.listenHost}]`
      : input.listenHost;
  return {
    ...input,
    listenPort: port,
    publicEndpoint: input.publicEndpoint ?? `http://${host}:${port}`,
  };
};

/** Shared listener routes that only remote clients use. */
const REMOTE_ROUTES = new Set(["/", "/connections", "/runner/register", "/runner/link"]);
const REMOTE_REQUEST_HEADERS = ["authorization", REMOTE_CONNECTION_HEADER];
const REMOTE_SUBPROTOCOLS = [REMOTE_SOCKET_CONNECTION_PREFIX, REMOTE_SOCKET_AUTHORIZATION_PREFIX];

/** A remote request header, a remote preflight, or a remote socket subprotocol. */
const carriesRemoteHeaders = (request: Request): boolean => {
  const { headers } = request;
  if (REMOTE_REQUEST_HEADERS.some((header) => headers.has(header))) return true;
  const subprotocols = headers.get("sec-websocket-protocol");
  if (subprotocols && REMOTE_SUBPROTOCOLS.some((prefix) => subprotocols.includes(prefix)))
    return true;
  if (request.method !== "OPTIONS") return false;
  return (headers.get("access-control-request-headers") ?? "")
    .toLowerCase()
    .split(",")
    .some((header) => REMOTE_REQUEST_HEADERS.includes(header.trim()));
};

/** Listener changes run in order so a late start cannot reopen disabled access. */
export const createRemoteAccessController = (
  services: RemoteHostServices,
  options: {
    shell: "electron" | "web";
    headless?: boolean;
    appVersion: string;
    approvalStore: Effect.Effect<RemoteApprovalStore, RemoteApprovalStoreError>;
    frontendOrigins?: ReadonlySet<string>;
    logger: WebLogger;
    reportFailure(cause: unknown): void;
    sharedListener?: {
      listenHost: string;
      listenPort(): number;
      isPrivateRequest(request: Request): boolean;
    };
  },
): RemoteAccessController => {
  const changes = Effect.runSync(PubSub.sliding<RemoteAccessState>({ capacity: 16, replay: 1 }));
  const lane = createSerialLane();
  let state: RemoteAccessState = {
    status: "disabled",
    configuration: null,
    connectedClients: null,
    clients: null,
    pairing: null,
  };
  let connected = new Set<string>();
  let server: NodeFetchServer<HostWebSocketData> | null = null;
  let work: ReturnType<typeof createRemoteWorkInterface> | null = null;
  let sharedMountPath = "";
  let sharedWork: ReturnType<typeof createRemoteWorkInterface> | null = null;
  let closed = false;
  const publish = (next: RemoteAccessState) => {
    state = next;
    PubSub.publishUnsafe(changes, next);
    return next;
  };
  publish(state);
  const admission = createRemoteAdmission({
    lane,
    approvalStore: options.approvalStore,
    available: () => state.status === "available",
    onChange: () => publish(snapshot()),
  });
  const snapshot = (next = state): RemoteAccessState => ({
    ...next,
    ...admission.view(next.status === "available", connected),
    connectedClients: connected.size,
  });
  /** The controls that correct a bind failure: options of `openducktor server`, or Settings. */
  const nextActions = options.headless
    ? {
        port: "Choose another port with --port, or close the app that uses this port.",
        address: "Set --host to an address of this computer.",
        listener: "Check --host, --port and --remote-endpoint, then start the server again.",
      }
    : {
        port: "Select Use another port, or close the app that uses this port.",
        address: "Choose a network, then enable remote control again.",
        listener:
          "Check the listening address and port, correct the endpoint, then enable remote access again.",
      };
  /** A bind failure names the port or the address that the operator can change. */
  const listenerFailure = (cause: unknown, listenHost: string, port: number): RemoteAccessError => {
    const code = cause instanceof Error && "code" in cause ? cause.code : undefined;
    if (code === "EADDRINUSE")
      return new RemoteAccessError({
        failure: {
          code: "port_in_use",
          message: `Port ${port} is in use by another app.`,
          nextAction: nextActions.port,
        },
      });
    if (code === "EADDRNOTAVAIL")
      return new RemoteAccessError({
        failure: {
          code: "unavailable",
          message: `The address ${listenHost} is not on this computer now.`,
          nextAction: nextActions.address,
        },
      });
    return toFailure(cause);
  };
  const toFailure = (cause: unknown): RemoteAccessError =>
    new RemoteAccessError({
      failure: {
        code: "unavailable",
        message: `Remote access failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        nextAction: nextActions.listener,
      },
    });
  const stop = (): Effect.Effect<void, RemoteAccessError> =>
    Effect.gen(function* () {
      admission.stop(null);
      work?.close();
      connected.clear();
      work = null;
      const previous = server;
      if (previous) {
        yield* Effect.tryPromise({ try: () => previous.stop(true), catch: toFailure });
        server = null;
      }
    });
  const disable = () =>
    lane.run(
      stop().pipe(
        Effect.map(() =>
          publish(
            snapshot({ ...state, status: "disabled", configuration: null, failure: undefined }),
          ),
        ),
      ),
    );
  const controller: RemoteAccessController = {
    readState: () =>
      lane.run(
        admission.load.pipe(
          Effect.map(() => publish(snapshot())),
          Effect.catch((cause) =>
            stop().pipe(
              Effect.ignore,
              Effect.map(() =>
                publish(failedRemoteAccessState(cause.failure, state.configuration)),
              ),
            ),
          ),
        ),
      ),
    revokeClient: (clientId) =>
      lane.run(
        Effect.gen(function* () {
          yield* admission.load;
          yield* admission.revoke(clientId);
          work?.revokeClient(clientId);
          return publish(snapshot());
        }),
      ),
    startPairing: (pairingOptions) =>
      lane.run(
        Effect.gen(function* () {
          if (state.status !== "available") return yield* remoteDisabled();
          yield* pairingOptions?.renew ? admission.renew() : admission.start();
          return publish(snapshot());
        }),
      ),
    stopPairing: () =>
      lane.run(
        Effect.sync(() => {
          admission.stop("stopped");
          return publish(snapshot());
        }),
      ),
    readNetworks: () =>
      Effect.try({
        try: () =>
          Object.entries(os.networkInterfaces()).flatMap(([name, entries]) => {
            // IPv4 avoids scoped link-local URLs. Keep usable IPv6 for IPv6-only networks.
            const usable =
              entries?.filter(
                (entry) =>
                  !entry.internal &&
                  !entry.address.includes("%") &&
                  (entry.family === "IPv4" ||
                    (entry.family === "IPv6" &&
                      !/^fe[89ab]/i.test(entry.address) &&
                      entry.scopeid === 0)),
              ) ?? [];
            const addresses = usable.filter((entry) => entry.family === "IPv4");
            return (addresses.length ? addresses : usable).map(({ address }) => ({
              name,
              address,
            }));
          }),
        catch: (cause) =>
          new RemoteAccessError({
            failure: {
              code: "unavailable",
              message: `Could not read this computer's networks: ${cause instanceof Error ? cause.message : String(cause)}`,
              nextAction: "Check the computer's network connection, then refresh the network list.",
            },
          }),
      }),
    states: Stream.fromPubSub(changes),
    disable,
    enable: (input) =>
      lane.run(
        Effect.uninterruptible(
          Effect.gen(function* () {
            const result = yield* Effect.result(
              Effect.gen(function* () {
                if (closed) return yield* toFailure(new Error("The shell host has stopped."));
                yield* stop();
                const parsed = yield* Effect.try({
                  try: () =>
                    (options.headless
                      ? serverAccessEnableInputSchema
                      : remoteAccessEnableInputSchema
                    ).parse(input),
                  catch: (cause) =>
                    new RemoteAccessError({
                      failure: {
                        code: "invalid_endpoint",
                        message: cause instanceof Error ? cause.message : String(cause),
                        nextAction:
                          "Enter a reachable work endpoint and valid listening address and port.",
                      },
                    }),
                });
                const { hostId } = yield* admission.load;
                publish({
                  ...snapshot({
                    ...state,
                    status: "starting",
                    configuration:
                      parsed.publicEndpoint === undefined
                        ? null
                        : { ...parsed, publicEndpoint: parsed.publicEndpoint },
                  }),
                  connectedClients: 0,
                });
                const configure = (port: number) => remoteAccessConfiguration(parsed, port);
                const openWork = (configuration: RemoteAccessConfiguration) => {
                  const current = createRemoteWorkInterface(services, {
                    ...options,
                    hostId,
                    admission: admission.port,
                    operator: controller,
                    publicEndpoint: configuration.publicEndpoint,
                    listenHost: parsed.listenHost,
                    frontendOrigins: new Set([
                      ...(options.frontendOrigins ?? []),
                      ...(parsed.webOrigins ?? []),
                    ]),
                    onClientsChanged: (clients) => {
                      if (work !== current) return;
                      if (
                        clients.size === connected.size &&
                        [...clients].every((clientId) => connected.has(clientId))
                      )
                        return;
                      connected = new Set(clients);
                      publish(snapshot());
                    },
                  });
                  work = current;
                  return current;
                };
                if (
                  options.sharedListener?.listenHost === parsed.listenHost &&
                  options.sharedListener.listenPort() === parsed.listenPort
                ) {
                  const configuration = configure(parsed.listenPort);
                  sharedMountPath = new URL(configuration.publicEndpoint).pathname.replace(
                    /\/$/,
                    "",
                  );
                  sharedWork = openWork(configuration);
                  return publish(
                    snapshot({ ...state, status: "available", configuration, failure: undefined }),
                  );
                }
                sharedWork = null;
                let current: ReturnType<typeof createRemoteWorkInterface>;
                server = yield* Effect.tryPromise({
                  try: () =>
                    startNodeFetchServer({
                      hostname: parsed.listenHost.replace(/^\[|\]$/g, ""),
                      port: parsed.listenPort,
                      fetch: (request, requestServer) => current.handle(request, requestServer),
                      onListening: (bound) => {
                        current = openWork(configure(bound.port));
                      },
                      websocket: hostWebSocketHandler,
                      onListenerError: (cause) => {
                        options.reportFailure(cause);
                        if (work !== current) return;
                        current.close();
                        publish({
                          ...snapshot({
                            ...state,
                            status: "failed",
                            failure: toFailure(cause).failure,
                          }),
                          connectedClients: 0,
                        });
                        void Effect.runPromise(lane.run(stop())).catch(options.reportFailure);
                      },
                      onError: (cause) => {
                        options.reportFailure(cause);
                      },
                    }),
                  catch: (cause) => listenerFailure(cause, parsed.listenHost, parsed.listenPort),
                });
                return publish(
                  snapshot({
                    ...state,
                    status: "available",
                    failure: undefined,
                    configuration: configure(server.port),
                  }),
                );
              }),
            );
            if (result._tag === "Success") return result.success;
            yield* stop();
            publish(failedRemoteAccessState(result.failure.failure, state.configuration));
            return yield* result.failure;
          }),
        ),
      ),
    close: () =>
      lane.run(
        Effect.gen(function* () {
          closed = true;
          yield* stop();
          publish(
            snapshot({ ...state, status: "disabled", configuration: null, failure: undefined }),
          );
          yield* admission.dispose();
          yield* PubSub.shutdown(changes);
        }),
      ),
    handleSharedRequest: (request, requestServer) => {
      if (!sharedWork || !options.sharedListener) return null;
      const explicitRemote =
        carriesRemoteHeaders(request) ||
        REMOTE_ROUTES.has(stripMountPath(new URL(request.url).pathname, sharedMountPath));
      if (!explicitRemote && options.sharedListener.isPrivateRequest(request)) return null;
      return sharedWork.handle(request, requestServer);
    },
  };
  return controller;
};

/** Partial configuration is a visible remote failure, never an implicit local default. */
export const enableRemoteAccessFromEnvironment = (
  controller: RemoteAccessController,
  environment: Readonly<Record<string, string | undefined>>,
): Effect.Effect<void> => {
  const host = environment.OPENDUCKTOR_REMOTE_HOST;
  const port = environment.OPENDUCKTOR_REMOTE_PORT;
  const endpoint = environment.OPENDUCKTOR_REMOTE_ENDPOINT;
  if (host === undefined && port === undefined && endpoint === undefined) return Effect.void;
  return controller
    .enable({
      listenHost: host ?? "",
      listenPort: port === undefined ? Number.NaN : Number(port),
      publicEndpoint: endpoint ?? "",
    })
    .pipe(
      Effect.asVoid,
      Effect.catch(() => Effect.void),
    );
};
