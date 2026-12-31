import type { Query, QueryClient, QueryKey } from "@tanstack/react-query";
import { isConnectionFailure } from "../lib/command-outcome";
import "../queries/query-meta";
import { connectionReconnectedEvent, type ReconnectionCoverage } from "./connection-control-events";
import type { ConnectionControlListener } from "../connection/host-connection";
import type { HostConnectionStateSource } from "../connection/host-connection-state";

/** Host reads that a reconnect reads again. A read that its own stream recovers is excluded. */
const hostQueries = {
  predicate: (query: Query) => query.meta?.skipHostRecovery !== true,
};

/** Event-owned baselines finish before active Query reads and the connection barrier. */
export const synchronizeConnectionState = async (
  queryClient: QueryClient,
  listeners: Iterable<ConnectionControlListener>,
  missedEvents: boolean,
  coverage: ReconnectionCoverage,
  restoreOwners?: (replayed: Set<Query>) => Promise<void>,
  backgroundKey?: QueryKey,
): Promise<void> => {
  // A full read from this admission already covers the query. A local patch, a read
  // from the previous connection or a later invalidation cannot give that guarantee.
  const replayed = new Set<Query>();
  const startedHere = new Set<Query>();
  const refreshed = new Set<Query>();
  const stop = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated") return;
    const { query, action } = event;
    if (action.type === "fetch") {
      refreshed.delete(query);
      replayed.delete(query);
      startedHere.add(query);
    } else if (action.type === "success" && !action.manual && startedHere.delete(query)) {
      refreshed.add(query);
    } else if (action.type === "invalidate" || action.type === "error") {
      startedHere.delete(query);
      refreshed.delete(query);
      replayed.delete(query);
    }
  });
  try {
    // A first read can wait for recovery to finish. Cancel it before listeners or the final
    // refetch join that read and wait for recovery to finish too.
    await queryClient.cancelQueries({
      predicate: (query) =>
        hostQueries.predicate(query) &&
        query.state.data === undefined &&
        query.state.fetchStatus === "fetching",
    });
    if (restoreOwners) await restoreOwners(replayed);
    const event = connectionReconnectedEvent(missedEvents, coverage);
    await Promise.all(Array.from(listeners, async (listener) => listener(event)));
  } finally {
    stop();
  }
  const remaining = {
    predicate: (query: Query) =>
      hostQueries.predicate(query) &&
      ((!refreshed.has(query) && !replayed.has(query)) ||
        query.state.isInvalidated ||
        query.state.status !== "success"),
  };
  // Only an existing value can serve its view during a background refresh. A reset
  // or invalidation during replay still requires a new baseline before admission.
  const background = new Set(
    backgroundKey
      ? queryClient.getQueryCache().findAll({
          queryKey: backgroundKey,
          type: "active",
          predicate: (query) =>
            remaining.predicate(query) &&
            query.state.status === "success" &&
            !query.state.isInvalidated,
        })
      : [],
  );
  // Invalidating a background refresh would turn it into a required baseline
  // if another disconnect occurs before the response arrives.
  const blocking = (query: Query) => !background.has(query) && remaining.predicate(query);
  await queryClient.invalidateQueries({ predicate: blocking, refetchType: "none" });
  const started = Date.now();
  if (background.size)
    void queryClient.refetchQueries(
      { type: "active", predicate: (query) => background.has(query) },
      { cancelRefetch: false },
    );
  await queryClient.refetchQueries({ type: "active", predicate: blocking });
  // A live change can invalidate a cached catalog while the other reads finish.
  // Join the replacement read that the change started.
  if (background.size)
    await queryClient.refetchQueries(
      {
        type: "active",
        predicate: (query) =>
          background.has(query) && query.state.status === "success" && query.state.isInvalidated,
      },
      { cancelRefetch: false },
    );
  // A read that the host answers with an error shows that error in its own view. Only a lost
  // connection fails the barrier, so the next attempt reads again.
  const lost = queryClient
    .getQueryCache()
    .findAll({ ...hostQueries, type: "active" })
    .find(
      (query) => query.state.errorUpdatedAt >= started && isConnectionFailure(query.state.error),
    );
  if (lost) throw lost.state.error;
};

/**
 * Reads the host queries again each time the connection returns to `connected`. Each read shows
 * its own failure. A remote host does this in its own synchronization.
 */
export const refetchHostQueriesOnRecovery = (
  connection: HostConnectionStateSource,
  queryClient: QueryClient,
): (() => void) => {
  let state = connection.getSnapshot();
  return connection.subscribe(() => {
    const previous = state;
    state = connection.getSnapshot();
    if (previous !== "connected" && state === "connected") {
      void queryClient.invalidateQueries(hostQueries);
    }
  });
};
