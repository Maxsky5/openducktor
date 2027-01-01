import { HOST_CHANNEL_SUBPROTOCOL, RUNNER_STREAM_PROTOCOL } from "@openducktor/contracts";
import { createNativeDeviceWebSocket } from "./native-device-websocket";
import type { NativeRemoteTransportDependencies } from "./native-remote-transport";

export const createDeviceWebSocket: NativeRemoteTransportDependencies["createWebSocket"] = (
  url,
  protocols,
  options,
) =>
  protocols[0] === HOST_CHANNEL_SUBPROTOCOL || protocols[0] === RUNNER_STREAM_PROTOCOL
    ? createNativeDeviceWebSocket(url, protocols, options)
    : new WebSocket(url, protocols, options);
