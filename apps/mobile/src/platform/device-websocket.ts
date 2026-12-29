import { HOST_CHANNEL_SUBPROTOCOL } from "@openducktor/contracts";
import { createNativeDeviceWebSocket } from "./native-device-websocket";
import type { NativeRemoteTransportDependencies } from "./native-remote-transport";

export const createDeviceWebSocket: NativeRemoteTransportDependencies["createWebSocket"] = (
  url,
  protocols,
  options,
) =>
  protocols[0] === HOST_CHANNEL_SUBPROTOCOL
    ? createNativeDeviceWebSocket(url, protocols, options)
    : new WebSocket(url, protocols, options);
