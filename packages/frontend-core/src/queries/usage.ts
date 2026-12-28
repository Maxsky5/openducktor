import {
  knownRuntimeKindValues,
  type RuntimeKind,
  type UsageReportReadInput,
} from "@openducktor/contracts";
import { hashKey, type QueryClient, queryOptions } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";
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
  if (enabledRuntimes.length === 0) return [];
  const enabled = new Set(enabledRuntimes);
  return knownRuntimeKindValues.filter((runtime) => enabled.has(runtime));
};

export type UsageReportSelection = UsageReportReadInput;

const usageReportQueryKey = (
  input: UsageReportSelection,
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
  input: UsageReportSelection,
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

export const usageReportQueryOptions = (
  input: UsageReportSelection,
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
      const shouldRefresh = client.getQueryData(queryKey) !== undefined || forced;
      const result = await connectionHost(client).usageReportRead(
        shouldRefresh ? { ...input, refresh: true } : input,
        signal,
      );
      if (forced && pendingRefreshKeys.get(client)?.keyHash === keyHash) {
        pendingRefreshKeys.delete(client);
      }
      return result;
    },
    staleTime: Infinity,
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
  void queryClient
    .refetchQueries({ queryKey: [USAGE_REPORT_KEY], type: "active" })
    .catch(() => undefined);
};
