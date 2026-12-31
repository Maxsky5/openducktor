import type { DeviceNetwork, DeviceNetworkSource } from "./lifecycle-controller";

/** One source lives for the process. iOS stops its path monitor when the last listener leaves. */
export const createNetworkSource = (
  read: () => Promise<DeviceNetwork>,
  listen: (changed: (network: DeviceNetwork) => void) => void,
): DeviceNetworkSource => {
  let current: DeviceNetwork = { isConnected: true, type: null };
  let pending: Promise<DeviceNetwork> | undefined;
  const listeners = new Set<(network: DeviceNetwork) => void>();
  const invalidate = () => {
    pending = undefined;
  };
  const update = (next: DeviceNetwork) => {
    // Even an unchanged live event is newer than an outstanding read.
    invalidate();
    if (next.isConnected === current.isConnected && next.type === current.type) return;
    current = next;
    for (const listener of listeners) listener(next);
  };
  const refresh = () => {
    if (pending) return;
    const request = read();
    pending = request;
    void request.then(
      (next) => {
        if (pending === request) update(next);
      },
      (cause) => {
        if (pending !== request) return;
        invalidate();
        console.warn("Could not read the device network state", cause);
      },
    );
  };
  listen(update);
  refresh();
  return {
    current: () => current,
    refresh,
    invalidate,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
