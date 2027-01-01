import { createMediaPreviews } from "./media-preview";
import { MAX_NEGOTIATION_BYTES, NegotiationBodyTooLarge, readLimitedJson } from "./limited-json";
import { WebHostRequestError } from "./effect/web-errors";
import {
  type AgentModelFavorite,
  runnerCommandCapability,
  agentModelFavoriteEditSchema,
  HOST_COMMAND_NAMES,
  hostChannelEventsOpenSchema,
  type HostCommandInputRecord,
  isDefaultRuntimeProfileId,
  parseJsonWith,
  REMOTE_BASELINE_CAPABILITIES,
  REMOTE_HOST_CHANNEL_OPEN_CAPABILITY,
  REMOTE_HOST_CHANNEL_PROBE_CAPABILITY,
  REMOTE_RUNNER_CAPABILITIES,
  runnerSecretSchema,
  runnerRegistrationSchema,
  REMOTE_COMPACT_TASK_LIST_CAPABILITY,
  compactTaskList,
  REMOTE_HISTORY_SUBAGENTS_CAPABILITY,
  REMOTE_HISTORY_TOOL_DETAILS_CAPABILITY,
  REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY,
  REMOTE_AGENT_ASSETS_CAPABILITY,
  REMOTE_PULL_REQUEST_SEARCH_CAPABILITY,
  REMOTE_RUNTIME_PROFILES_CAPABILITY,
  REMOTE_MODEL_FAVORITE_PROFILES_CAPABILITY,
  REMOTE_MESSAGE_QUEUE_DISMISS_CAPABILITY,
  REMOTE_SESSION_HTML_PREVIEWS_CAPABILITY,
  REMOTE_BROWSER_VIEWPORT_CAPABILITY,
  REMOTE_WORKFLOW_DESIGNER_CAPABILITY,
  REMOTE_SHARED_REPO_FILES_CAPABILITY,
  REMOTE_SESSION_MCP_CAPABILITY,
  REMOTE_COMPOSER_PREDICTIONS_CAPABILITY,
  REMOTE_TOOL_GROUP_VISIBLE_CALLS_CAPABILITY,
  REMOTE_SESSION_DIRECTORY_CONTEXT_CAPABILITY,
  REMOTE_SESSION_MENTIONS_CAPABILITY,
  REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY,
  REMOTE_BROWSER_CAPABILITY,
  REMOTE_SUBAGENTS_CAPABILITY,
  REMOTE_MODEL_SELECTION_CAPABILITY,
  REMOTE_SIDE_CHATS_CAPABILITY,
  REMOTE_SIDE_CHAT_TITLES_CAPABILITY,
  REMOTE_SESSION_SNOOZE_CAPABILITY,
  REMOTE_SESSION_PULL_REQUESTS_CAPABILITY,
  REMOTE_BRANCH_AUTO_UPDATE_CAPABILITY,
  REMOTE_THEME_READ_CAPABILITY,
  MEDIA_PREVIEW_CAPABILITY,
  MEDIA_PREVIEW_PATH,
  FILE_DOWNLOAD_CAPABILITY,
  EXTERNAL_FILE_STREAMS_CAPABILITY,
  REMOTE_CONNECTION_HEADER,
  REMOTE_MAX_REPLY_BYTES,
  REMOTE_PROTOCOL_VERSION,
  REMOTE_SOCKET_CONNECTION_PREFIX,
  REMOTE_SOCKET_AUTHORIZATION_PREFIX,
  remoteConnectionRequestSchema,
  remoteClientHelloSchema,
  systemListOpenInToolsRequestSchema,
  type RemoteFailure,
  type RemoteHostDescriptor,
  type RemoteNegotiationResult,
  type RemoteConnectionRequest,
  isRemotePairingFailure,
  readBearerToken,
  remoteConnectionTokenSchema,
  remoteFailure,
} from "@openducktor/contracts";
import { hostCommandFailure, type EffectNodeHostCommandRouter } from "@openducktor/host";
import { Effect } from "effect";
import { randomBytes } from "node:crypto";
import type { RemoteAdmissionPort } from "./remote-admission";
import { localAttachmentPreviewResponse } from "./local-attachment-preview";
import { routeTaskAssetHttpRequest } from "./task-asset-http-server";
import { createTaskEventLeaseManager, type TaskEventLeaseManager } from "./task-event-leases";
import { type BufferedHostEventBus } from "./host-event-bus";
import { createHostChannelSocketData, type HostChannelReply } from "./host-channel";
import { HOST_SOCKET_PROTOCOLS, type HostWebSocketData } from "./host-websocket-handler";
import { offeredSubprotocols, tokensMatch } from "./socket-offer";
import { stripMountPath } from "./request-path";
import { type NodeFetchServer } from "./node-fetch-server";
import { createSocketData } from "./terminals/terminal-websocket-handler";
import type { WebLogger } from "./logger";
import { isRequestHostAllowed, allowedHostnamesFor, isLoopbackHost } from "./http-origin";

export type RemoteHostServices = Pick<
  EffectNodeHostCommandRouter,
  | "dispatch"
  | "hostInstanceId"
  | "hostSettings"
  | "taskEventStream"
  | "notificationStream"
  | "openTerminalSession"
  | "taskAssetReadService"
  | "previewAttachment"
  | "streamMedia"
  | "streamRunner"
  | "runnerNetwork"
> & {
  eventBus: BufferedHostEventBus;
};
type Connection = {
  clientId: string;
  token: string;
  /**
   * The mobile app is a native client. Its socket can send the host origin, but its stream
   * requests send no `Origin`, so its leases use the native client rule.
   */
  nativeClient: boolean;
  capabilities: ReadonlySet<string>;
  abort: AbortController;
  leases: TaskEventLeaseManager;
  activeStreams: number;
  expiry: ReturnType<typeof setTimeout> | null;
};

const defaultProfileFavoritesOnly = (
  favorites: readonly AgentModelFavorite[],
): AgentModelFavorite[] =>
  favorites.flatMap((favorite) => {
    if (favorite.runtimeProfileId === undefined) return [favorite];
    if (!isDefaultRuntimeProfileId(favorite.runtimeKind, favorite.runtimeProfileId)) return [];
    const { runtimeProfileId: _defaultProfileId, ...canonical } = favorite;
    return [canonical];
  });
const MAX_CONNECTIONS = 128;
const MAX_LEASES_PER_CONNECTION = 32;
const readNegotiationBody = async (request: Request): Promise<RemoteConnectionRequest> => {
  const body = await readLimitedJson(request);
  const parsed = remoteConnectionRequestSchema.safeParse(body);
  if (parsed.success) return parsed.data;
  // Legacy hellos are read only to return the compatibility refusal, never for admission.
  const legacy = remoteClientHelloSchema.safeParse(body);
  if (!legacy.success || legacy.data.supportedProtocolVersions.includes(REMOTE_PROTOCOL_VERSION))
    throw parsed.error;
  return { ...legacy.data, clientKind: "browser" };
};

const HOST_CAPABILITIES: readonly string[] = [
  ...REMOTE_BASELINE_CAPABILITIES,
  REMOTE_HOST_CHANNEL_OPEN_CAPABILITY,
  REMOTE_HOST_CHANNEL_PROBE_CAPABILITY,
  ...REMOTE_RUNNER_CAPABILITIES,
  REMOTE_SUBAGENTS_CAPABILITY,
  REMOTE_MODEL_SELECTION_CAPABILITY,
  REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY,
  REMOTE_BROWSER_CAPABILITY,
  REMOTE_COMPACT_TASK_LIST_CAPABILITY,
  REMOTE_HISTORY_TOOL_DETAILS_CAPABILITY,
  REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY,
  REMOTE_HISTORY_SUBAGENTS_CAPABILITY,
  REMOTE_SESSION_HTML_PREVIEWS_CAPABILITY,
  REMOTE_AGENT_ASSETS_CAPABILITY,
  REMOTE_BROWSER_VIEWPORT_CAPABILITY,
  REMOTE_PULL_REQUEST_SEARCH_CAPABILITY,
  REMOTE_WORKFLOW_DESIGNER_CAPABILITY,
  REMOTE_RUNTIME_PROFILES_CAPABILITY,
  REMOTE_MODEL_FAVORITE_PROFILES_CAPABILITY,
  REMOTE_SHARED_REPO_FILES_CAPABILITY,
  REMOTE_SESSION_MCP_CAPABILITY,
  REMOTE_COMPOSER_PREDICTIONS_CAPABILITY,
  REMOTE_TOOL_GROUP_VISIBLE_CALLS_CAPABILITY,
  REMOTE_MESSAGE_QUEUE_DISMISS_CAPABILITY,
  REMOTE_SESSION_DIRECTORY_CONTEXT_CAPABILITY,
  REMOTE_SESSION_MENTIONS_CAPABILITY,
  REMOTE_SIDE_CHATS_CAPABILITY,
  REMOTE_SIDE_CHAT_TITLES_CAPABILITY,
  REMOTE_SESSION_SNOOZE_CAPABILITY,
  REMOTE_SESSION_PULL_REQUESTS_CAPABILITY,
  REMOTE_BRANCH_AUTO_UPDATE_CAPABILITY,
  REMOTE_THEME_READ_CAPABILITY,
  MEDIA_PREVIEW_CAPABILITY,
  FILE_DOWNLOAD_CAPABILITY,
  EXTERNAL_FILE_STREAMS_CAPABILITY,
];

const WORK_COMMANDS = new Set<string>(HOST_COMMAND_NAMES);
/** Commands that act on the machine of the host. Only the local shell may send them. */
const SHELL_COMMANDS = new Set([
  "open_external_url",
  "system_open_directory_in_tool",
  "system_open_file",
]);
/** Network resources observe the supplied host. They never create or dispose it. */
export const createRemoteWorkInterface = (
  services: RemoteHostServices,
  options: {
    shell: "electron" | "web";
    appVersion: string;
    /** The stable ID of this host in its settings file. */
    hostId: string;
    publicEndpoint: string;
    listenHost: string;
    frontendOrigins?: ReadonlySet<string>;
    logger: WebLogger;
    reportFailure(cause: unknown): void;
    /** Checks saved access or a pairing code, in the host admission order. */
    admission: RemoteAdmissionPort;
    operator?: Pick<
      import("./remote-access-controller").RemoteAccessController,
      "startPairing" | "stopPairing"
    >;
    onClientsChanged?(clients: ReadonlySet<string>): void;
  },
) => {
  const capabilities = [...HOST_CAPABILITIES];
  const descriptor: RemoteHostDescriptor = {
    shell: options.shell,
    appVersion: options.appVersion,
    hostInstanceId: services.hostInstanceId,
    hostId: options.hostId,
    serverId: services.runnerNetwork.serverId,
    accessPolicy: "pairing",
    protocols: [{ version: REMOTE_PROTOCOL_VERSION, capabilities }],
  };
  const endpoint = new URL(options.publicEndpoint);
  const mountPath = endpoint.pathname.replace(/\/$/, "");
  const allowedHosts = allowedHostnamesFor({
    bindHost: options.listenHost,
    externalUrl: options.publicEndpoint,
  });
  const origins = new Set([
    endpoint.origin,
    "https://app.openducktor.dev",
    // Packaged desktop windows send `null` on HTTP requests and `file://` on WebSocket handshakes.
    "null",
    "file://",
    ...(options.frontendOrigins ?? []),
  ]);
  const mediaPreviews = createMediaPreviews(services.streamMedia);
  const connections = new Map<string, Connection>();
  let closed = false;
  const clientsChanged = () =>
    options.onClientsChanged?.(
      new Set(
        [...connections.values()]
          .filter((connection) => connection.activeStreams > 0)
          .map((connection) => connection.clientId),
      ),
    );
  /** Ends a connection. A batch of releases sends one client notice at its end instead. */
  const release = (id: string, notify = true) => {
    const connection = connections.get(id);
    if (!connection) return;
    connections.delete(id);
    if (connection.expiry) clearTimeout(connection.expiry);
    connection.abort.abort();
    connection.leases.dispose();
    if (notify) clientsChanged();
  };
  const armExpiry = (id: string, connection: Connection) => {
    if (connection.expiry) clearTimeout(connection.expiry);
    connection.expiry = null;
    if (connection.activeStreams > 0) return;
    connection.expiry = setTimeout(() => release(id), 60_000);
    connection.expiry.unref?.();
  };
  const ownStream = (id: string, connection: Connection, signal: AbortSignal) => {
    connection.activeStreams += 1;
    if (connection.expiry) clearTimeout(connection.expiry);
    connection.expiry = null;
    const detach = () => {
      connection.activeStreams -= 1;
      // A released connection already sent its notice.
      if (connections.get(id) !== connection) return;
      armExpiry(id, connection);
      clientsChanged();
    };
    signal.addEventListener("abort", detach, { once: true });
    if (signal.aborted) detach();
    else clientsChanged();
  };
  const runners = services.runnerNetwork.listen(
    options.publicEndpoint,
    options.reportFailure,
    options.operator,
  );
  const close = () => {
    runners.close();
    closed = true;
    for (const id of connections.keys()) release(id, false);
    clientsChanged();
  };
  const negotiate = (
    hello: RemoteConnectionRequest,
    proof: string | null,
  ): Effect.Effect<RemoteNegotiationResult> =>
    options.admission.run(
      Effect.gen(function* () {
        if (closed) return { status: "rejected", failure: remoteAccessDisabled() };
        if (!hello.supportedProtocolVersions.includes(REMOTE_PROTOCOL_VERSION)) {
          let updateSide: RemoteFailure["updateSide"] = "both";
          if (hello.supportedProtocolVersions.every((version) => version > REMOTE_PROTOCOL_VERSION))
            updateSide = "host";
          else if (
            hello.supportedProtocolVersions.every((version) => version < REMOTE_PROTOCOL_VERSION)
          )
            updateSide = "client";
          return {
            status: "rejected",
            failure: {
              ...remoteFailure(
                "protocol_mismatch",
                `Client ${hello.appVersion} protocols ${hello.supportedProtocolVersions.join(", ")} do not match ${descriptor.shell} ${descriptor.appVersion} protocol ${REMOTE_PROTOCOL_VERSION}.`,
                `Update ${updateSide} to a release that supports a shared remote protocol.`,
              ),
              host: descriptor,
              client: remoteClientHelloSchema.strip().parse(hello),
              updateSide,
            },
          };
        }
        const missing = hello.requiredCapabilities.filter((name) => !capabilities.includes(name));
        if (missing.length) {
          return {
            status: "rejected",
            failure: {
              ...remoteFailure(
                "capability_missing",
                `Required capabilities are unavailable: ${missing.join(", ")}.`,
                "Update the host or use supported capabilities.",
              ),
              host: descriptor,
              client: remoteClientHelloSchema.strip().parse(hello),
              updateSide: "host",
              missingCapabilities: missing.map((name) => ({
                name,
                reason: "This host does not implement this capability.",
              })),
            },
          };
        }
        if (connections.size >= MAX_CONNECTIONS)
          return {
            status: "rejected",
            failure: remoteFailure(
              "unavailable",
              "The host connection limit is reached.",
              "Close unused connections and retry.",
            ),
          };
        const admitted = yield* Effect.result(options.admission.authorize(hello, proof));
        if (admitted._tag === "Failure")
          return { status: "rejected", failure: admitted.failure.failure };
        const connectionId = crypto.randomUUID();
        const connectionToken = randomBytes(32).toString("base64url");
        const connection: Connection = {
          clientId: admitted.success.clientId,
          token: connectionToken,
          nativeClient: hello.clientKind === "mobile",
          capabilities: new Set(
            [...hello.requiredCapabilities, ...hello.optionalCapabilities].filter((name) =>
              capabilities.includes(name),
            ),
          ),
          abort: new AbortController(),
          leases: createTaskEventLeaseManager({
            taskEventStream: services.taskEventStream,
            reportDeliveryFailure: ({ cause }) => options.reportFailure(cause),
          }),
          activeStreams: 0,
          expiry: null,
        };
        connections.set(connectionId, connection);
        armExpiry(connectionId, connection);
        return {
          status: "accepted",
          host: descriptor,
          connectionId,
          connectionToken,
          authorization: admitted.success.authorization,
          protocolVersion: REMOTE_PROTOCOL_VERSION,
          missingOptionalCapabilities: hello.optionalCapabilities.filter(
            (name) => !capabilities.includes(name),
          ),
        };
      }),
    );
  /** Runs a command of a remote client. Shell functions stay with the local shell. */
  const invoke = async (
    command: string,
    args: HostCommandInputRecord,
    signal: AbortSignal,
    granted: ReadonlySet<string>,
  ): Promise<HostChannelReply> => {
    const refused = (code: RemoteFailure["code"], message: string, nextAction: string) => ({
      error: { kind: "refused" as const, failure: remoteFailure(code, message, nextAction) },
    });
    if (SHELL_COMMANDS.has(command) || !WORK_COMMANDS.has(command))
      return refused(
        "function_unavailable",
        `Shell function ${command} is unavailable remotely.`,
        "Use the local shell for this action.",
      );
    if (
      command === "filesystem_read_text_file" &&
      args.mediaPreview === true &&
      !granted.has(MEDIA_PREVIEW_CAPABILITY)
    )
      return refused(
        "function_unavailable",
        "This connection did not request media streams.",
        "Reconnect with media preview support.",
      );
    if (command === "filesystem_prepare_file_download" && !granted.has(FILE_DOWNLOAD_CAPABILITY))
      return refused(
        "function_unavailable",
        "This connection did not request file downloads.",
        "Reconnect with file download support.",
      );
    const capability = runnerCommandCapability(command, args);
    if (capability && !granted.has(capability))
      return refused(
        "function_unavailable",
        `This command requires ${capability}.`,
        "Update the remote client and reconnect.",
      );
    const profiles = granted.has(REMOTE_MODEL_FAVORITE_PROFILES_CAPABILITY);
    if (command === "system_list_open_in_tools") {
      if (!systemListOpenInToolsRequestSchema.safeParse(args).success)
        return refused(
          "invalid_protocol",
          "The open-in tools request is invalid.",
          "Update the client to the host's protocol.",
        );
      // Remote clients cannot launch host apps.
      return { result: [] };
    }
    // Only a cancelled host read stops. Other accepted work outlives the socket and listener.
    try {
      if (command === "tasks_list" && granted.has(REMOTE_COMPACT_TASK_LIST_CAPABILITY)) {
        const cards = await Effect.runPromise(services.dispatch(command, args), { signal });
        return { result: compactTaskList(cards) };
      }
      if (command === "workspace_get_settings_snapshot" && !profiles) {
        const snapshot = await Effect.runPromise(services.dispatch(command, args), { signal });
        return {
          result: {
            ...snapshot,
            agentModelFavorites: defaultProfileFavoritesOnly(snapshot.agentModelFavorites),
          },
        };
      }
      if (command === "workspace_update_agent_model_favorites") {
        const edit = agentModelFavoriteEditSchema.safeParse(args.change);
        if (!edit.success || Object.keys(args).length !== 1)
          return refused(
            "invalid_protocol",
            "Set one favorite at a time.",
            "Update the remote client and reload Settings.",
          );
        if (!profiles && edit.data.target.runtimeProfileId !== undefined)
          return refused(
            "function_unavailable",
            "This client cannot edit a named profile favorite.",
            "Update the remote client before editing this profile.",
          );
        const saved = await Effect.runPromise(services.dispatch(command, args), { signal });
        return { result: profiles ? saved : defaultProfileFavoritesOnly(saved) };
      }
      return { result: await Effect.runPromise(services.dispatch(command, args), { signal }) };
    } catch (cause) {
      return hostCommandFailure(cause);
    }
  };
  const runnerRefusal = (error: Error & { _tag: string }, message: string) => {
    if (error._tag === "HostValidationError") return new Response(message, { status: 401 });
    options.reportFailure(error);
    return new Response("Runner admission is unavailable. Check the server log.", { status: 503 });
  };
  const handle = async (
    request: Request,
    server: NodeFetchServer<HostWebSocketData>,
  ): Promise<Response | undefined> => {
    if (!isRequestHostAllowed(request, allowedHosts))
      return new Response("Request host is not allowed.", { status: 403 });
    const origin = request.headers.get("origin");
    if (origin !== null && !origins.has(origin) && !isLocalClientOrigin(origin))
      return new Response("Request origin is not allowed.", { status: 403 });
    const cors = origin
      ? {
          "access-control-allow-origin": origin,
          "access-control-allow-credentials": "true",
          vary: "Origin",
        }
      : {};
    if (request.method === "OPTIONS")
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          "access-control-allow-headers": `content-type, authorization, ${REMOTE_CONNECTION_HEADER}`,
          "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
          // Connection requests and resource reads with custom headers need a preflight. Browsers
          // reuse it for 10 minutes.
          "access-control-max-age": "600",
        },
      });
    if (closed) return remoteFailureResponse(remoteAccessDisabled(), cors);
    const url = new URL(request.url);
    const route = stripMountPath(url.pathname, mountPath);
    url.pathname = route;
    try {
      if (route === "/" && request.method === "GET") return remoteJson(descriptor, 200, cors);
      if (route === "/runner/register" || route === "/runner/link") {
        const secret = readBearerToken(request.headers.get("authorization"), runnerSecretSchema);
        if (
          !secret ||
          url.search ||
          origin !== null ||
          request.headers.has(REMOTE_CONNECTION_HEADER) ||
          request.headers.has("sec-websocket-protocol")
        )
          return new Response("Use runner authorization on a direct runner connection.", {
            status: 401,
          });
        if (route === "/runner/register") {
          if (request.method !== "POST") return new Response(null, { status: 405 });
          const registration = runnerRegistrationSchema.parse(await readLimitedJson(request));
          const result = await Effect.runPromise(
            Effect.result(runners.redeem(secret, registration)),
          );
          if (result._tag === "Failure")
            return runnerRefusal(
              result.failure,
              "Registration refused. Check the token and the runner ID.",
            );
          return remoteJson(result.success, 201, {});
        }
        if (
          request.method !== "GET" ||
          request.headers.get("upgrade")?.toLowerCase() !== "websocket"
        )
          return new Response(null, { status: 426 });
        const result = await Effect.runPromise(Effect.result(runners.admit(secret)));
        if (result._tag === "Failure")
          return runnerRefusal(result.failure, "Runner access refused. Check registration.");
        if (!server.upgrade({ data: { kind: "runner", admission: result.success } }))
          return new Response(null, { status: 426 });
        return undefined;
      }
      if (route === "/connections" && request.method === "POST") {
        const input = await readNegotiationBody(request);
        const result = await Effect.runPromise(
          negotiate(input, request.headers.get("authorization")),
        );
        if (result.status === "rejected") return remoteFailureResponse(result.failure, cors);
        return remoteJson(result, 201, cors);
      }
      if (route.startsWith(MEDIA_PREVIEW_PATH)) {
        if (request.headers.has("authorization") || request.headers.has(REMOTE_CONNECTION_HEADER))
          return new Response(null, { status: 403 });
        return await mediaPreviews.serve(request, route);
      }
      const socketProtocol =
        request.method === "GET" ? HOST_SOCKET_PROTOCOLS.get(route) : undefined;
      const protocols = socketProtocol === undefined ? [] : offeredSubprotocols(request);
      const connectionTag = protocols
        .find((v) => v.startsWith(REMOTE_SOCKET_CONNECTION_PREFIX))
        ?.slice(REMOTE_SOCKET_CONNECTION_PREFIX.length);
      const authorizationTag = protocols
        .find((v) => v.startsWith(REMOTE_SOCKET_AUTHORIZATION_PREFIX))
        ?.slice(REMOTE_SOCKET_AUTHORIZATION_PREFIX.length);
      const authorizationHeader = request.headers.get("authorization");
      const token =
        authorizationHeader === null
          ? authorizationTag
          : readBearerToken(authorizationHeader, remoteConnectionTokenSchema);
      const headerId = request.headers.get(REMOTE_CONNECTION_HEADER);
      // Browser WebSockets cannot set request headers, so they send the ID as a subprotocol.
      const id = headerId === null ? connectionTag : headerId;
      if (
        (connectionTag && headerId !== null && connectionTag !== headerId) ||
        (authorizationTag && authorizationHeader !== null && token !== authorizationTag)
      )
        return remoteFailureResponse(
          remoteFailure(
            "invalid_protocol",
            "Socket connection contexts do not agree.",
            "Use the current negotiated connection.",
          ),
          cors,
        );
      const connection = id ? connections.get(id) : undefined;
      if (!id || !connection)
        return remoteFailureResponse(
          remoteFailure(
            "connection_expired",
            "Remote compatibility negotiation is required or has expired.",
            "Connect again with supported protocol versions and capabilities.",
          ),
          cors,
        );
      if (!tokensMatch(token, connection.token))
        return remoteFailureResponse(
          remoteFailure(
            "authorization_rejected",
            "The remote access credential is missing or invalid.",
            "Enter the current host pairing code.",
          ),
          cors,
        );
      if (route === "/connections/current" && request.method === "DELETE") {
        release(id);
        return new Response(null, { status: 204, headers: cors });
      }
      armExpiry(id, connection);
      server.bindResponseLifetime(connection.abort.signal);
      const signal = AbortSignal.any([request.signal, connection.abort.signal]);
      const scoped = new Request(url, { method: request.method, headers: request.headers, signal });
      if (socketProtocol !== undefined) {
        if (
          protocols.length !== 3 ||
          protocols[0] !== socketProtocol ||
          protocols[1] !== `${REMOTE_SOCKET_CONNECTION_PREFIX}${id}` ||
          protocols[2] !== `${REMOTE_SOCKET_AUTHORIZATION_PREFIX}${token}`
        )
          return remoteFailureResponse(
            remoteFailure(
              "invalid_protocol",
              "Socket protocol and negotiated connection tag must agree.",
              `Update the client and host, then offer ${socketProtocol} and the current connection ID.`,
            ),
            cors,
          );
        let initialEvents = null;
        if (route === "/channel" && url.search) {
          if (!connection.capabilities.has(REMOTE_HOST_CHANNEL_OPEN_CAPABILITY))
            return remoteFailureResponse(
              remoteFailure(
                "function_unavailable",
                "This connection did not negotiate opening events during the channel upgrade.",
                "Open events after the upgrade or reconnect with channel open support.",
              ),
              cors,
            );
          const events = url.searchParams.get("events");
          if (url.searchParams.size === 1 && events !== null)
            initialEvents = parseJsonWith(hostChannelEventsOpenSchema, events);
          if (!initialEvents)
            return remoteFailureResponse(
              remoteFailure(
                "invalid_protocol",
                "The channel upgrade query is invalid.",
                "Send one events parameter with a valid events.open request.",
              ),
              cors,
            );
        }
        if (route === "/runner-stream" && !connection.capabilities.has(REMOTE_BROWSER_CAPABILITY))
          return remoteFailureResponse(
            remoteFailure(
              "capability_missing",
              "Browser streaming was not negotiated.",
              "Update the client and reconnect.",
            ),
            cors,
          );
        ownStream(id, connection, signal);
        const upgraded = server.upgrade({
          data:
            route === "/runner-stream"
              ? {
                  kind: "client_stream",
                  streamRunner: services.streamRunner,
                  admission: connection.abort.signal,
                }
              : route === "/channel"
                ? createHostChannelSocketData({
                    media: {
                      previews: mediaPreviews,
                      origin: connection.nativeClient ? "" : (origin ?? ""),
                    },
                    initialEvents,
                    hostEvents: services.eventBus.stream(),
                    notifications: services.notificationStream,
                    leases: connection.leases,
                    maxLeases: MAX_LEASES_PER_CONNECTION,
                    probeEnabled: connection.capabilities.has(REMOTE_HOST_CHANNEL_PROBE_CAPABILITY),
                    invoke: (command, args, signal) =>
                      invoke(command, args, signal, connection.capabilities),
                    maxReplyBytes: REMOTE_MAX_REPLY_BYTES,
                    refusal: () =>
                      closed || connection.abort.signal.aborted
                        ? remoteFailure(
                            "remote_disabled",
                            "Remote admission ended before this request was accepted.",
                            "Reconnect to an enabled host and retry this refused request.",
                          )
                        : null,
                    signal: connection.abort.signal,
                    reportFailure: options.reportFailure,
                  })
                : createSocketData({
                    connectionId: crypto.randomUUID(),
                    openTerminalSession: services.openTerminalSession,
                    logger: options.logger,
                    onBackgroundFailure: options.reportFailure,
                    remoteSignal: connection.abort.signal,
                  }),
        });
        return upgraded
          ? undefined
          : remoteFailureResponse(
              remoteFailure(
                "transport_failure",
                "WebSocket upgrade failed.",
                "Check the proxy WebSocket forwarding.",
              ),
              cors,
            );
      }
      if (route === "/local-attachment-preview" && request.method === "GET") {
        return await Effect.runPromise(
          localAttachmentPreviewResponse(
            new Request(url, scoped),
            services.previewAttachment,
            cors,
          ),
          { signal },
        );
      }
      const resource = await Effect.runPromise(
        routeTaskAssetHttpRequest({
          authorize: Effect.void,
          request: scoped,
          corsHeaders: cors,
          taskAssetReadService: services.taskAssetReadService,
        }),
      );
      if (resource) return resource;
      return remoteFailureResponse(
        remoteFailure(
          "function_unavailable",
          "Remote function is unavailable.",
          "Use a supported work route.",
        ),
        cors,
      );
    } catch (cause) {
      if (cause instanceof NegotiationBodyTooLarge)
        return remoteFailureResponse(
          remoteFailure(
            "invalid_protocol",
            `The connection hello exceeds the ${MAX_NEGOTIATION_BYTES}-byte limit.`,
            "Send a smaller connection hello without extra fields or padding.",
          ),
          cors,
        );
      if (cause instanceof WebHostRequestError)
        return remoteJson({ error: "resource_failed", message: cause.message }, cause.status, cors);
      return remoteFailureResponse(
        remoteFailure(
          "invalid_protocol",
          "The remote request is invalid.",
          "Correct the request or reconnect with the supported protocol.",
        ),
        cors,
      );
    }
  };
  return {
    handle,
    close,
    revokeClient: (clientId: string) => {
      for (const [id, connection] of connections)
        if (connection.clientId === clientId) release(id, false);
      clientsChanged();
    },
  };
};

const remoteAccessDisabled = (): RemoteFailure =>
  remoteFailure(
    "remote_disabled",
    "Remote access is disabled.",
    "Ask the host operator to enable remote access.",
  );
const remoteJson = <Payload>(payload: Payload, status: number, headers: HeadersInit): Response =>
  new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store, private",
      ...headers,
    },
  });
const remoteFailureResponse = (failure: RemoteFailure, headers: HeadersInit): Response => {
  let status = 409;
  if (failure.code === "protocol_mismatch") status = 426;
  else if (failure.code === "invalid_protocol") status = 400;
  else if (isRemotePairingFailure(failure.code)) status = 401;
  else if (failure.code === "authorization_storage_failed") status = 503;
  else if (failure.code === "remote_disabled" || failure.code === "unavailable") status = 503;
  return remoteJson({ status: "rejected", failure }, status, headers);
};

// Local browser clients use OS-assigned ports; packaged Electron sends an opaque origin.
function isLocalClientOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return ["http:", "https:"].includes(url.protocol) && isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
}
