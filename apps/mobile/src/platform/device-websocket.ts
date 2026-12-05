import type { NativeRemoteTransportDependencies } from "./native-remote-transport";

export const createDeviceWebSocket: NativeRemoteTransportDependencies["createWebSocket"] = (
  url,
  protocols,
  options,
) => new WebSocket(url, protocols, options);
