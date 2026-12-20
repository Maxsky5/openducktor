import { useSyncExternalStore } from "react";
import { useHostConnection } from "./client-connection-react";
import type { HostConnection } from "./host-connection";

/** True only on a remote host connection that negotiated `capability`. Local hosts return false. */
export const hasRemoteHostCapability = (
  host: Pick<HostConnection, "hasCapability">,
  capability: string,
): boolean => host.hasCapability !== undefined && host.hasCapability(capability);

/** Whether the current host serves an optional remote capability. It updates on a reconnect. */
export const useHostCapability = (capability: string): boolean => {
  const host = useHostConnection();
  const read = () => host.hasCapability?.(capability) ?? true;
  return useSyncExternalStore(host.connectionState.subscribe, read, read);
};

/** Whether the current remote host negotiated `capability`. Always false on local hosts. */
export const useRemoteHostCapability = (capability: string): boolean => {
  const host = useHostConnection();
  const read = () => hasRemoteHostCapability(host, capability);
  return useSyncExternalStore(host.connectionState.subscribe, read, read);
};
