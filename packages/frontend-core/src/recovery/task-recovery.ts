import type { Query, QueryClient } from "@tanstack/react-query";
import type { CompiledWorkflowCatalog } from "@openducktor/workflows";
import { canReplayTaskBoard } from "../queries/task-view-sync";
import { settingsSnapshotQueryOptions } from "../queries/workspace";
import { taskQueryKeys } from "../queries/tasks";
import { workflowQueryKeys, withWorkflowRecovery } from "../queries/workflows";
import type { RemoteTaskSubscriptions } from "./task-subscriptions";

const current = (query: Query) =>
  query.state.status === "success" &&
  !query.state.isInvalidated &&
  query.state.fetchStatus === "idle";

/** Only uninterrupted host and task streams can vouch for the previous board. A task gap
 * runs the normal snapshot, which also loads its own workflow metadata. */
export const restoreTaskViews = async (
  client: QueryClient,
  tasks: RemoteTaskSubscriptions,
  signal: AbortSignal,
  replayHost: string | null,
  replayed: Set<Query>,
): Promise<void> => {
  const cache = client.getQueryCache();
  const catalog = cache.find({ queryKey: workflowQueryKeys.catalog });
  if (
    !replayHost ||
    !catalog ||
    !current(catalog) ||
    client.getQueryData<CompiledWorkflowCatalog>(workflowQueryKeys.catalog)?.hostInstanceId !==
      replayHost
  ) {
    await withWorkflowRecovery(client, async () => {
      signal.throwIfAborted();
      await tasks.synchronize();
    });
    return;
  }
  // Checkout-specific workflow files can change outside the host journal.
  replayed.add(catalog);
  const boards = cache
    .findAll({
      queryKey: taskQueryKeys.all,
      type: "active",
      predicate: current,
    })
    .filter((query) => canReplayTaskBoard(client, query));
  for (const board of boards) replayed.add(board);

  // The host can increase Done retention while the device sleeps. The replay cannot
  // restore cards that the previous window excluded. Read settings alongside the lease.
  const key = settingsSnapshotQueryOptions().queryKey;
  const previous = client.getQueryState(key);
  const [continuous] = await Promise.all([
    tasks.synchronize(),
    boards.length > 0 && previous?.data
      ? client.refetchQueries({ queryKey: key, exact: true, type: "active" })
      : undefined,
  ]);
  if (!continuous) {
    replayed.clear();
    return;
  }
  const settings = client.getQueryState(key);
  // Disconnect can invalidate settings. Compare the last value with a new successful read.
  const sameRetention =
    previous?.data !== undefined &&
    previous.status === "success" &&
    settings?.data !== undefined &&
    settings.status === "success" &&
    settings.dataUpdateCount > previous.dataUpdateCount &&
    !settings.isInvalidated &&
    settings.data.kanban.doneVisibleDays === previous.data.kanban.doneVisibleDays;
  for (const board of boards) {
    if (!sameRetention || !canReplayTaskBoard(client, board)) replayed.delete(board);
  }
};
