import {
  type AggregateUsageReport,
  REMOTE_USAGE_RUNNERS_CAPABILITY,
  knownRuntimeKindValues,
  type RunnersListResult,
  type RuntimeKind,
  type UsageReportReadInput,
} from "@openducktor/contracts";
import { hashKey, type QueryClient, queryOptions } from "@tanstack/react-query";
import { connectionHost, connectionOf } from "../connection/client-connection";
import { runnerQueryKeys } from "./runner-keys";
import { SETTINGS_SNAPSHOT_STALE_TIME_MS, workspaceQueryKeys } from "./workspace-keys";

/** Profile changes invalidate the runner's sources with its settings. */
export const usageSourcesQueryOptions = (runnerId: string) =>
  queryOptions({
    queryKey: [...workspaceQueryKeys.settings(), "usage-sources", runnerId] as const,
    queryFn: ({ client }) => connectionHost(client).usageSourcesList(runnerId),
    staleTime: SETTINGS_SNAPSHOT_STALE_TIME_MS,
  });

/**
 * The usage report of one selection. It stays until Refresh or an enabled-runtime change, which
 * reads it again. A newer selection cancels the read of the one before it on the host.
 */
const USAGE_REPORT_KEY = "usage-report";

/**
 * Tracks a single pending forced-refresh query key per `QueryClient` when an explicit Refresh
 * changes the eligible runtime set and moves the page to a fresh query key. Persists across
 * automatic retries until that fetch completes, the runtime set changes again, or the caller
 * clears it.
 */
const pendingRefreshKeys = new WeakMap<QueryClient, { keyHash: string; runtimesKey: string }>();

const canonicalUsageRuntimes = (enabledRuntimes: readonly RuntimeKind[]): RuntimeKind[] => {
  const enabled = new Set(enabledRuntimes);
  return knownRuntimeKindValues.filter((runtime) => enabled.has(runtime));
};

const usageReportQueryKey = (
  input: UsageReportReadInput,
  enabledRuntimes: readonly RuntimeKind[],
  sourceScopeKey = "",
) =>
  [
    USAGE_REPORT_KEY,
    canonicalUsageRuntimes(enabledRuntimes),
    input.range,
    input.runtime,
    input.usageSourceId ?? null,
    sourceScopeKey,
    input.targetRunnerId ?? null,
  ] as const;

/** True when a Usage report query key belongs to the given enabled runtime set. */
export const sameUsageReportRuntimes = (
  queryKey: readonly unknown[] | undefined,
  enabledRuntimes: readonly RuntimeKind[],
  sourceScopeKey = "",
): boolean => {
  const keyRuntimes = queryKey?.[1];
  const canonical = canonicalUsageRuntimes(enabledRuntimes);
  if (!Array.isArray(keyRuntimes) || keyRuntimes.length !== canonical.length) return false;
  if ((queryKey?.[5] ?? "") !== sourceScopeKey) return false;
  return canonical.every((runtime, index) => keyRuntimes[index] === runtime);
};

/** Marks the next read of this selection and enabled runtime set as an explicit refresh. */
export const markUsageReportRefresh = (
  queryClient: QueryClient,
  input: UsageReportReadInput,
  enabledRuntimes: readonly RuntimeKind[],
  sourceScopeKey = "",
): void => {
  const canonical = canonicalUsageRuntimes(enabledRuntimes);
  pendingRefreshKeys.set(queryClient, {
    keyHash: hashKey(usageReportQueryKey(input, canonical, sourceScopeKey)),
    runtimesKey: `${canonical.join(",")}|${sourceScopeKey}`,
  });
};

/** Clears any pending explicit refresh handed off across an enabled-runtime change. */
export const clearPendingUsageRefresh = (queryClient: QueryClient): void => {
  pendingRefreshKeys.delete(queryClient);
};

/** The runners that the report calls unavailable and the list shows online. */
const reconnectedRunners = (report: AggregateUsageReport | undefined, list: RunnersListResult) =>
  list.runners.filter(
    ({ runnerId, status }) =>
      status === "online" &&
      report?.missing.some((row) => row.runnerId === runnerId && row.status !== "online"),
  );

/**
 * Reads a report again when it missed a runner that is online now. The scope in the report key
 * names the online runner instances. Without this instance, the page moves to a new key and reads.
 */
export const refreshReconnectedUsage = (client: QueryClient, list: RunnersListResult): void => {
  void client.invalidateQueries(
    {
      queryKey: [USAGE_REPORT_KEY],
      predicate: ({ queryKey }) =>
        reconnectedRunners(client.getQueryData<AggregateUsageReport>(queryKey), list).some(
          ({ instanceId }) => instanceId !== null && String(queryKey[5]).includes(instanceId),
        ),
    },
    // An event and a list read can report the same reconnect.
    { cancelRefetch: false },
  );
};

const stillReads = (report: AggregateUsageReport): boolean => (report.pending?.length ?? 0) > 0;

/** True when the host can answer this read with the runners that are ready. */
const readsSeveralRunners = (client: QueryClient, input: UsageReportReadInput): boolean =>
  !input.targetRunnerId &&
  !input.usageSourceId &&
  (client.getQueryData<RunnersListResult>(runnerQueryKeys.list)?.runners.length ?? 0) > 1 &&
  (connectionOf(client).host.hasCapability?.(REMOTE_USAGE_RUNNERS_CAPABILITY) ?? true);

export const usageReportQueryOptions = (
  input: UsageReportReadInput,
  enabledRuntimes: readonly RuntimeKind[] = [],
  sourceScopeKey = "",
) =>
  queryOptions({
    queryKey: usageReportQueryKey(input, enabledRuntimes, sourceScopeKey),
    // A read of a selection that has a result is a refresh: it checks the history again. A new
    // selection can use a recent check of the host and answers from its index at once, unless an
    // explicit Refresh changed the eligible runtime set and marked this key for refresh.
    queryFn: async ({ client, queryKey, signal }) => {
      const keyHash = hashKey(queryKey);
      const forced = pendingRefreshKeys.get(client)?.keyHash === keyHash;
      const shown = client.getQueryData<AggregateUsageReport>(queryKey);
      const read: UsageReportReadInput =
        forced || (shown && !stillReads(shown)) ? { ...input, refresh: true } : input;
      const host = connectionHost(client);
      const readRunners = () => client.getQueryData<RunnersListResult>(runnerQueryKeys.list);
      const before = readRunners();
      let next = read;
      let result: AggregateUsageReport | null = null;
      // A slow runner never holds up the first report: the other runners show meanwhile.
      if (!shown && readsSeveralRunners(client, input)) {
        const ready = await host.usageReportRead({ ...read, readyRunners: true }, signal);
        if (stillReads(ready)) {
          signal.throwIfAborted();
          client.setQueryData(queryKey, ready);
          // The first read checked the ready runners a moment ago.
          next = input;
        } else result = ready;
      }
      result ??= await host.usageReportRead(next, signal);
      // A list that arrived during the read found no report to invalidate.
      const runners = readRunners();
      if (runners && runners !== before && reconnectedRunners(result, runners).length > 0)
        result = await host.usageReportRead({ ...input, refresh: true }, signal);
      if (forced && pendingRefreshKeys.get(client)?.keyHash === keyHash) {
        pendingRefreshKeys.delete(client);
      }
      return result;
    },
    // A selection that changed before all runners answered reads the rest when it comes back.
    staleTime: ({ state }) => (state.data && stillReads(state.data) ? 0 : Infinity),
    // A cold read can take a minute, so reconnect recovery must not wait for it. The connection
    // reads it again after admission with `refreshUsageReports`.
    meta: { skipHostRecovery: true },
  });

/**
 * Drops every Usage result when access to the host ends or another host instance answers. An
 * open page shows loading, and its read waits for the next connection.
 */
export const clearUsageReports = (queryClient: QueryClient): Promise<void> => {
  pendingRefreshKeys.delete(queryClient);
  return queryClient.resetQueries({ queryKey: [USAGE_REPORT_KEY] });
};

/** Removes cached Usage reports and pending refresh markers from a different enabled runtime set. */
export const pruneUsageReportsForRuntimes = (
  queryClient: QueryClient,
  enabledRuntimes: readonly RuntimeKind[],
  sourceScopeKey = "",
): void => {
  const canonical = canonicalUsageRuntimes(enabledRuntimes);
  const runtimesKey = `${canonical.join(",")}|${sourceScopeKey}`;
  const pending = pendingRefreshKeys.get(queryClient);
  if (pending && pending.runtimesKey !== runtimesKey) {
    pendingRefreshKeys.delete(queryClient);
  }
  queryClient.removeQueries({
    queryKey: [USAGE_REPORT_KEY],
    predicate: (query) => !sameUsageReportRuntimes(query.queryKey, canonical, sourceScopeKey),
  });
};

/** Reads the open Usage report again after a reconnect, without holding up the connection. */
export const refreshUsageReports = (queryClient: QueryClient): void => {
  void queryClient.refetchQueries({ queryKey: [USAGE_REPORT_KEY], type: "active" });
};
