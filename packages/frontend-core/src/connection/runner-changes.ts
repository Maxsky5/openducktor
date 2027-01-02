import { createTransferState } from "./transfer-state";
import { unavailableRunnerId } from "../lib/command-outcome";
import type { RunnersListResult } from "@openducktor/contracts";
import { runnerCandidates } from "@openducktor/core";
import { partialMatchKey, type Query, type QueryClient } from "@tanstack/react-query";
import { isConnectionControlEvent } from "../recovery/connection-control-events";
import type { HostConnection } from "./host-connection";
import { workspaceQueryKeys } from "../queries/workspace-keys";
import { workflowQueryKeys } from "../queries/workflows";
import { writeModelSettingsToQueries } from "../queries/model-settings";
import { writeAgentModelFavoritesToQueries } from "../queries/workspace";
import { runnerQueryKeys } from "../queries/runner-keys";
import { dropRemovedRunners } from "../queries/removed-runners";
import { dropDisconnectedResources } from "../queries/runner-resources";
import { refreshReconnectedUsage } from "../queries/usage";

export const newerRunnerList = (current: RunnersListResult | undefined, next: RunnersListResult) =>
  current && current.hostInstanceId === next.hostInstanceId && current.revision >= next.revision
    ? current
    : next;

/** Only these runners supply a checkout. A revoked runner supplies none, also when it was offline. */
const activeRunnerIds = (list: RunnersListResult) =>
  runnerCandidates(list.runners)
    .map(({ runnerId }) => runnerId)
    .sort()
    .join();

/** Subscribes once, before the baseline. The connection owns the subscription to its last read. */
export const createRunnerChanges = (host: HostConnection, client: QueryClient) => {
  const transfers = createTransferState(client);
  let subscribed: Promise<void> | undefined;
  let stop: (() => void) | undefined;
  let disposed = false;
  const subscribe = async () => {
    const release = await host.subscribeRunnerChanges((event) => {
      if (disposed) return;
      if (isConnectionControlEvent(event)) return transfers.reset();
      if (event.channel === "openducktor://runner-transfers-updated")
        return transfers.apply(event.payload);
      if (event.channel === "openducktor://model-settings-changed")
        return writeModelSettingsToQueries(client, event.payload);
      if (event.channel === "openducktor://model-favorites-changed") {
        return event.payload.favorites
          ? writeAgentModelFavoritesToQueries(client, event.payload.favorites)
          : client.invalidateQueries({ queryKey: workspaceQueryKeys.settingsSnapshot() });
      }
      const next = event.payload;
      const previous = client.getQueryData<RunnersListResult>(runnerQueryKeys.list);
      if (previous && newerRunnerList(previous, next) === previous) return;
      const priorOnline = new Map(
        previous?.runners
          .filter((row) => row.status === "online")
          .map((row) => [row.runnerId, row.instanceId]),
      );
      const online = new Set<unknown>();
      const unavailable = new Set<unknown>();
      for (const runner of next.runners) {
        if (runner.status !== "online") {
          unavailable.add(runner.runnerId);
          continue;
        }
        if (priorOnline.get(runner.runnerId) !== runner.instanceId) online.add(runner.runnerId);
        priorOnline.delete(runner.runnerId);
      }
      // Recovery can read a machine before it reconnects. Inactive Git views reuse their
      // previous result on mount, and diagnostics would report that old error as a new failure.
      // An open view reads again and keeps its data until then. A closed one starts no read here,
      // and keeps its last data too, such as the models of the runner.
      const reconnected = new Set<Query>();
      if (online.size) {
        for (const query of client.getQueryCache().getAll()) {
          const id = unavailableRunnerId(query.state.error);
          if (!id || !online.has(id)) continue;
          if (!query.isActive()) {
            if (query.state.data === undefined) {
              query.reset();
              continue;
            }
            query.setState({ status: "success", error: null });
          }
          reconnected.add(query);
        }
      }
      client.setQueryData(runnerQueryKeys.list, next);
      dropRemovedRunners(client, previous, next);
      dropDisconnectedResources(client, previous, next);
      refreshReconnectedUsage(client, next);
      const missed =
        previous &&
        (previous.hostInstanceId !== next.hostInstanceId || next.revision > previous.revision + 1);
      // Older hosts do not distinguish a checkout change from a token update.
      const readsChanged =
        !previous ||
        missed ||
        next.bindingsChanged !== false ||
        online.size > 0 ||
        priorOnline.size > 0 ||
        activeRunnerIds(previous) !== activeRunnerIds(next);
      void client.invalidateQueries({
        predicate: (query) =>
          // A read of an unavailable runner can only fail. It reads again when the runner returns.
          // The server adds the workflows of an only checkout to the workspace board.
          (readsChanged &&
            !query.queryKey.some((key) => unavailable.has(key)) &&
            (query.queryKey[0] === workspaceQueryKeys.all[0] ||
              partialMatchKey(query.queryKey, workflowQueryKeys.workspaces))) ||
          reconnected.has(query) ||
          query.queryKey.some((key) => online.has(key)),
      });
      void client.invalidateQueries({ queryKey: runnerQueryKeys.tokens });
      if (missed) void client.invalidateQueries({ queryKey: runnerQueryKeys.list });
    });
    if (disposed) release();
    else stop = release;
  };
  return {
    transfers,
    list: async () => {
      subscribed ??= subscribe().catch((cause) => {
        subscribed = undefined;
        throw cause;
      });
      await subscribed;
      if (disposed) throw new Error("The runner subscription has closed.");
      const next = await host.client.runnersList();
      // A read after a lost event stream can be the only sign of the reconnected runner.
      const previous = client.getQueryData<RunnersListResult>(runnerQueryKeys.list);
      const current = newerRunnerList(previous, next);
      dropRemovedRunners(client, previous, current);
      dropDisconnectedResources(client, previous, current);
      refreshReconnectedUsage(client, current);
      return next;
    },
    dispose: () => {
      disposed = true;
      stop?.();
    },
  };
};
