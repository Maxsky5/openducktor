import type {
  RemoteAccessBridge,
  RemoteAccessConfiguration,
  RemoteAccessState,
} from "@openducktor/contracts";
import type { HostSelection } from "@/lib/host-location";

/** The web runner on its own host. Its operations do nothing. */
export const hostSelectionFixture = (overrides: Partial<HostSelection> = {}): HostSelection => ({
  target: { kind: "local" },
  localHost: "web",
  confirm: async (endpoint) => endpoint,
  select: async () => {},
  disconnect: async () => {},
  ...overrides,
});

export const REMOTE_ACCESS_CONFIGURATION: RemoteAccessConfiguration = {
  listenHost: "192.168.1.9",
  listenPort: 14328,
  publicEndpoint: "http://192.168.1.9:14328",
};

export const REMOTE_ACCESS_OFF: RemoteAccessState = {
  status: "disabled",
  configuration: null,
  pairing: null,
  clients: [],
  connectedClients: 0,
};

/** Remote control with one detected network. Each command except enable and disable keeps `initial`. */
export const remoteAccessBridgeFixture = (
  initial: RemoteAccessState = REMOTE_ACCESS_OFF,
  overrides: Partial<RemoteAccessBridge> = {},
): RemoteAccessBridge => ({
  readState: async () => initial,
  readNetworks: async () => [{ name: "en0", address: "192.168.1.9" }],
  enable: async () => ({
    ...REMOTE_ACCESS_OFF,
    status: "available",
    configuration: REMOTE_ACCESS_CONFIGURATION,
  }),
  disable: async () => REMOTE_ACCESS_OFF,
  revokeClient: async () => initial,
  startPairing: async () => initial,
  stopPairing: async () => initial,
  subscribeState: async () => () => {},
  ...overrides,
});
