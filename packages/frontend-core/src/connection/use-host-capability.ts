import { useSyncExternalStore } from "react";
import { useHostConnection } from "./client-connection-react";

/** Whether the current host serves an optional remote capability. It updates on a reconnect. */
export const useHostCapability = (capability: string): boolean => {
  const host = useHostConnection();
  const read = () => host.hasCapability?.(capability) ?? true;
  return useSyncExternalStore(host.connectionState.subscribe, read, read);
};

/** Whether the current remote host negotiated `capability`. Always false on local hosts. */
export const useRemoteHostCapability = (capability: string): boolean => {
  const host = useHostConnection();
  const read = () => host.hasCapability?.(capability) === true;
  return useSyncExternalStore(host.connectionState.subscribe, read, read);
};
