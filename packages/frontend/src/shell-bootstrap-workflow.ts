import type { QueryClient } from "@tanstack/react-query";
import type { LocalHost } from "./lib/host-location";
import type { ShellBridge } from "./lib/shell-bridge";

export type OpenDucktorShellBootstrapOptions = {
  createShellBridge: (queryClient: QueryClient) => ShellBridge;
  hosts: {
    localHost: LocalHost | null;
    defaultEndpoint?: string | undefined;
    createRemoteBridge: (
      endpoint: string,
      local: ShellBridge | undefined,
      queryClient: QueryClient,
    ) => ShellBridge;
    /**
     * Confirms that this client can use a host before the switch, and pairs it when a code is
     * given, so the new page connects with saved access.
     */
    confirmRemoteAccess: (endpoint: string, pairingCode: string | undefined) => Promise<void>;
    navigate?: () => Promise<void>;
  };
  prepare?: () => void | Promise<void>;
  routerMode?: "browser" | "hash";
};
