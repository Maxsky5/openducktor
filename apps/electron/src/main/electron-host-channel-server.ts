import { createPortForwards } from "@openducktor/remote-host/port-forwards";
import { createMediaPreviews } from "@openducktor/remote-host/media-preview";
import type { EffectNodeHostCommandRouter } from "@openducktor/host";
import {
  MEDIA_PREVIEW_PATH,
  HOST_CHANNEL_SUBPROTOCOL,
  RUNNER_STREAM_PROTOCOL,
  REMOTE_SOCKET_AUTHORIZATION_PREFIX,
} from "@openducktor/contracts";
import {
  createHostChannelSocketData,
  type HostChannelOptions,
} from "@openducktor/remote-host/host-channel";
import {
  hostWebSocketHandler,
  type HostWebSocketData,
} from "@openducktor/remote-host/host-websocket-handler";
import { startNodeFetchServer } from "@openducktor/remote-host/node-fetch-server";
import { offeredSubprotocols, tokensMatch } from "@openducktor/remote-host/socket-offer";
import { randomBytes } from "node:crypto";
import type { ElectronHostChannelEndpoint } from "../shared/electron-bridge-contract";

const LOOPBACK_HOST = "127.0.0.1";

/** Loopback frames gain nothing from compression, so the desktop channel sends them as they are. */
const desktopWebSocketHandler = { ...hostWebSocketHandler, perMessageDeflate: false };

export type ElectronHostChannelServer = {
  forwards: ReturnType<typeof createPortForwards>;
  readonly endpoint: ElectronHostChannelEndpoint;
  stop(): Promise<void>;
};

/**
 * Serves the host channel of the desktop windows on a loopback port. A socket must come from a
 * renderer origin and offer the per-launch token, which only OpenDucktor windows receive over IPC.
 * Only an authorized channel can register a media stream on this listener.
 */
export const startElectronHostChannelServer = async ({
  rendererOrigins,
  streamMedia,
  streamRunner,
  channel,
  onError,
}: {
  rendererOrigins: ReadonlySet<string>;
  streamRunner: EffectNodeHostCommandRouter["streamRunner"];
  streamMedia: EffectNodeHostCommandRouter["streamMedia"];
  channel: HostChannelOptions;
  onError(cause: unknown): void;
}): Promise<ElectronHostChannelServer> => {
  const forwards = createPortForwards(streamRunner);
  const mediaPreviews = createMediaPreviews(streamMedia);
  const token = randomBytes(32).toString("base64url");
  const authorization = `${REMOTE_SOCKET_AUTHORIZATION_PREFIX}${token}`;
  const server = await startNodeFetchServer<HostWebSocketData>({
    hostname: LOOPBACK_HOST,
    port: 0,
    websocket: desktopWebSocketHandler,
    onError,
    fetch(request, requestServer) {
      const url = new URL(request.url);
      // A page that resolves another name to loopback cannot reach the channel.
      if (request.headers.get("host") !== `${LOOPBACK_HOST}:${requestServer.port}`)
        return new Response("Request host is not allowed.", { status: 403 });
      if (url.pathname.startsWith(MEDIA_PREVIEW_PATH))
        return mediaPreviews.serve(request, url.pathname);
      const isStream = url.pathname === "/runner-stream";
      if ((!isStream && url.pathname !== "/channel") || request.method !== "GET")
        return new Response("Not found.", { status: 404 });
      const origin = request.headers.get("origin") ?? "";
      if (!rendererOrigins.has(origin))
        return new Response("Socket origin is not allowed.", { status: 403 });
      const offered = offeredSubprotocols(request);
      if (
        offered.length !== 2 ||
        offered[0] !== (isStream ? RUNNER_STREAM_PROTOCOL : HOST_CHANNEL_SUBPROTOCOL) ||
        !tokensMatch(offered[1], authorization)
      )
        return new Response("Socket authorization is missing or invalid.", { status: 401 });
      return requestServer.upgrade({
        data: isStream
          ? { kind: "client_stream", streamRunner }
          : createHostChannelSocketData({
              ...channel,
              media: { previews: mediaPreviews, origin },
            }),
      })
        ? undefined
        : new Response("WebSocket upgrade failed.", { status: 500 });
    },
  });
  return {
    forwards,
    endpoint: { url: `ws://${LOOPBACK_HOST}:${server.port}/channel`, token },
    stop: () => {
      forwards.close();
      channel.leases.dispose();
      return server.stop(true);
    },
  };
};
