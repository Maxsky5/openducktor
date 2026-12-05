import type { RemoteTransport } from "@openducktor/host-client/remote";
import { OpenDucktorNetwork } from "../../modules/openducktor-network";
import { createDeviceWebSocket } from "./device-websocket";
import { createNativeRemoteTransport } from "./native-remote-transport";

/** The HTTP and WebSocket adapters of this platform. */
export const createDeviceRemoteTransport = (): RemoteTransport =>
  createNativeRemoteTransport({
    network: OpenDucktorNetwork,
    createWebSocket: createDeviceWebSocket,
    createRequestId: () => crypto.randomUUID(),
  });
