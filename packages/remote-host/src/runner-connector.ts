import {
  HOST_CHANNEL_HEARTBEAT_INTERVAL_MS,
  HOST_CHANNEL_SILENCE_LIMIT_MS,
  HOST_CHANNEL_MAX_CLIENT_MESSAGE_BYTES,
  remoteHostDescriptorSchema,
  runnerCredentialSchema,
  serverEndpointSchema,
} from "@openducktor/contracts";
import { readWire } from "@openducktor/contracts/wire-reader";
import {
  RunnerConnectionError,
  type RunnerConnectorPort,
  type LinkTransportEnd,
} from "@openducktor/host";
import { Effect } from "effect";
import { WebSocket } from "ws";
import { isLoopbackHost } from "./http-origin";
import { NegotiationReadError, readLimitedJson } from "./limited-json";
import { createSocketLink } from "./runner-socket";

const refusal = (message: string) => new RunnerConnectionError({ retryable: false, message });
const unavailable = () =>
  new RunnerConnectionError({
    retryable: true,
    message:
      "Cannot reach the server. Check the URL, TLS certificate, WebSocket proxy and network connection.",
  });
const connectionError = (cause: unknown) =>
  cause instanceof RunnerConnectionError ? cause : unavailable();

const serverEndpoint = (value: string, consent: boolean, warn: (message: string) => void) => {
  const parsed = serverEndpointSchema.safeParse(value);
  if (!parsed.success || !/^https?:\/\//i.test(value) || /[?#\\]/.test(value))
    throw refusal("Use an HTTPS server URL without credentials, a query or a fragment.");
  const url = new URL(parsed.data);
  const serverUrl = url.href.replace(/\/$/, "");
  const allowHttp = url.protocol === "http:" && !isLoopbackHost(url.hostname);
  if (allowHttp) {
    const risk = `HTTP exposes runner credentials and work sent to ${serverUrl}.`;
    if (!consent)
      throw refusal(
        `${risk} Use HTTPS, or pass --allow-http only for this address on a protected network.`,
      );
    warn(risk);
  }
  return { serverUrl, allowHttp };
};

const notAccepted = () =>
  new RunnerConnectionError({
    retryable: true,
    message:
      "The server does not accept runners at this address now. Check that remote control is on, the full work endpoint, the proxy and the server version.",
  });

const request = async (url: string, init: RequestInit, signal: AbortSignal) => {
  const response = await fetch(url, {
    ...init,
    redirect: "manual",
    signal: AbortSignal.any([signal, AbortSignal.timeout(HOST_CHANNEL_SILENCE_LIMIT_MS)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status >= 500) throw unavailable();
    if (response.status >= 300 && response.status < 400)
      throw refusal("The runner cannot follow redirects. Enter the final HTTPS work endpoint.");
    // Discovery carries no proof, so no status can refuse the saved credential.
    if (init.method !== "POST") throw notAccepted();
    if (response.status === 401 || response.status === 403)
      throw refusal(
        "Registration refused. Check the runner ID and request a new token from the server.",
      );
    throw refusal(
      "This endpoint does not accept runners. Check the full work endpoint and server version.",
    );
  }
  try {
    return await readLimitedJson(response);
  } catch (cause) {
    if (cause instanceof NegotiationReadError) throw unavailable();
    throw refusal(
      "The server returned an invalid response. Check the work endpoint and update the server.",
    );
  }
};

const discover: RunnerConnectorPort["discover"] = (endpoint) =>
  Effect.tryPromise({
    try: async (signal) => {
      const descriptor = readWire(
        remoteHostDescriptorSchema,
        await request(endpoint.serverUrl, {}, signal),
      );
      if (descriptor.status !== "read" || !descriptor.data.serverId)
        throw refusal(
          "No runner server ID at this address. Check the endpoint and update the server.",
        );
      return descriptor.data.serverId;
    },
    catch: connectionError,
  });

const openSocket = (serverUrl: string, credential: string, signal: AbortSignal) =>
  new Promise<LinkTransportEnd>((resolve, reject) => {
    const url = new URL(serverUrl + "/runner/link");
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url, {
      headers: { authorization: "Bearer " + credential },
      handshakeTimeout: HOST_CHANNEL_SILENCE_LIMIT_MS,
      perMessageDeflate: false,
      followRedirects: false,
      maxPayload: HOST_CHANNEL_MAX_CLIENT_MESSAGE_BYTES,
      // Let the welcome handler finish before dispatching requests in the same TCP read.
      allowSynchronousEvents: false,
    });
    const abort = () => socket.terminate();
    signal.addEventListener("abort", abort, { once: true });
    let lastSeen = performance.now();
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const alive = () => {
      lastSeen = performance.now();
    };
    socket.on("ping", alive);
    socket.on("pong", alive);
    const link = createSocketLink({
      bufferedAmount: () => socket.bufferedAmount,
      close: (code, reason) => socket.close(code, reason),
      send(frame) {
        if (socket.readyState !== WebSocket.OPEN) return 0;
        socket.send(frame, { binary: true }, (cause) => {
          if (cause) socket.terminate();
          else if (socket.bufferedAmount === 0) link.drain();
        });
        return frame.byteLength;
      },
    });
    socket.on("message", (data, binary) => {
      alive();
      if (!binary)
        return link.transport.close(
          refusal("The server sent a non-binary runner frame. Update the server."),
        );
      link.message(
        Array.isArray(data)
          ? Buffer.concat(data)
          : data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : data,
      );
    });
    socket.once("open", () => {
      signal.removeEventListener("abort", abort);
      alive();
      heartbeat = setInterval(() => {
        if (performance.now() - lastSeen >= HOST_CHANNEL_SILENCE_LIMIT_MS)
          return socket.terminate();
        if (socket.readyState === WebSocket.OPEN) socket.ping();
      }, HOST_CHANNEL_HEARTBEAT_INTERVAL_MS);
      heartbeat.unref();
      resolve(link.transport);
    });
    socket.once("unexpected-response", (_request, response) => {
      const status = response.statusCode ?? 0;
      reject(
        status === 401 || status === 403
          ? refusal(
              "The server refused the runner credential. Check revocation and register this runner again.",
            )
          : status >= 300 && status < 400
            ? refusal(
                "The runner cannot follow redirects. Register with the final HTTPS work endpoint.",
              )
            : status >= 400 && status < 500
              ? notAccepted()
              : unavailable(),
      );
      response.destroy();
      socket.terminate();
    });
    socket.on("error", () => reject(unavailable()));
    socket.once("close", () => {
      clearInterval(heartbeat);
      signal.removeEventListener("abort", abort);
      const error = unavailable();
      link.disconnected(error);
      reject(error);
    });
    if (signal.aborted) abort();
  });

/** Discovery sends no proof. Every reconnect checks the identity before sending the credential. */
export const createRunnerConnector = (warn: (message: string) => void): RunnerConnectorPort => ({
  endpoint: (url, allowHttp) =>
    Effect.try({ try: () => serverEndpoint(url, allowHttp, warn), catch: connectionError }),
  discover,
  redeem: ({ serverUrl }, token, registration) =>
    Effect.tryPromise({
      try: async (signal) => {
        const response = await request(
          serverUrl + "/runner/register",
          {
            method: "POST",
            headers: { authorization: "Bearer " + token, "content-type": "application/json" },
            body: JSON.stringify(registration),
          },
          signal,
        );
        const read = readWire(runnerCredentialSchema, response);
        if (
          read.status !== "read" ||
          read.data.serverId !== registration.serverId ||
          read.data.runnerId !== registration.runnerId
        )
          throw refusal("The issued credential does not match the runner and server.");
        return read.data;
      },
      catch: connectionError,
    }),
  connect: (binding, credential) =>
    Effect.gen(function* () {
      if ((yield* discover(binding)) !== binding.serverId)
        return yield* refusal(
          "The server ID changed. Restore the original server at the saved endpoint.",
        );
      return yield* Effect.tryPromise({
        try: (signal) => openSocket(binding.serverUrl, credential, signal),
        catch: connectionError,
      });
    }),
});
