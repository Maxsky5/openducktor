import type { RuntimeKind, UsageReportReadInput } from "@openducktor/contracts";
import { hashKey, type QueryClient, queryOptions } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";

/**
 * The usage report of one selection. It stays until Refresh or an enabled-runtime change, which
 * reads it again. A newer selection cancels the read of the one before it on the host.
 */
const USAGE_REPORT_KEY = "usage-report";

/**
 * Tracks a single pending forced-refresh query key per `QueryClient` when an explicit Refresh
 * changes the eligible runtime set and moves the page to a fresh query key. Persists across
 * automatic retries until that fetch completes or the caller clears it.
 */
const pendingRefreshKeys = new WeakMap<QueryClient, string>();

const usageReportQueryKey = (
  input: UsageReportReadInput,
  enabledRuntimes: readonly RuntimeKind[],
) => [USAGE_REPORT_KEY, [...enabledRuntimes], input.range, input.runtime] as const;

const sameListValues = (left: readonly unknown[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

export const sameRuntimeList = (
  left: readonly RuntimeKind[],
  right: readonly RuntimeKind[],
): boolean => sameListValues(left, right);

/** True when a Usage report query key belongs to the given enabled runtime set. */
export const sameUsageReportRuntimes = (
  queryKey: readonly unknown[] | undefined,
  enabledRuntimes: readonly RuntimeKind[],
): boolean => {
  const keyRuntimes = queryKey?.[1];
  return Array.isArray(keyRuntimes) && sameListValues(keyRuntimes, enabledRuntimes);
};

/** Marks the next read of this selection and enabled runtime set as an explicit refresh. */
export const markUsageReportRefresh = (
  queryClient: QueryClient,
  input: UsageReportReadInput,
  enabledRuntimes: readonly RuntimeKind[],
): void => {
  pendingRefreshKeys.set(queryClient, hashKey(usageReportQueryKey(input, enabledRuntimes)));
};

/** Clears any pending explicit refresh handed off across an enabled-runtime change. */
export const clearPendingUsageRefresh = (queryClient: QueryClient): void => {
  pendingRefreshKeys.delete(queryClient);
};

export const usageReportQueryOptions = (
  input: UsageReportReadInput,
  enabledRuntimes: readonly RuntimeKind[] = [],
) =>
  queryOptions({
    queryKey: usageReportQueryKey(input, enabledRuntimes),
    // A read of a selection that has a result is a refresh: it checks the history again. A new
    // selection can use a recent check of the host and answers from its index at once, unless an
    // explicit Refresh changed the eligible runtime set and marked this key for refresh.
    queryFn: async ({ client, queryKey, signal }) => {
      const keyHash = hashKey(queryKey);
      const forced = pendingRefreshKeys.get(client) === keyHash;
      const shouldRefresh = client.getQueryData(queryKey) !== undefined || forced;
      const result = await connectionHost(client).usageReportRead(
        shouldRefresh ? { ...input, refresh: true } : input,
        signal,
      );
      if (forced && pendingRefreshKeys.get(client) === keyHash) {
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

/** Removes cached Usage reports that belong to a different enabled runtime set. */
export const pruneUsageReportsForRuntimes = (
  queryClient: QueryClient,
  enabledRuntimes: readonly RuntimeKind[],
): void => {
  queryClient.removeQueries({
    queryKey: [USAGE_REPORT_KEY],
    predicate: (query) => !sameUsageReportRuntimes(query.queryKey, enabledRuntimes),
  });
};

/** Reads the open Usage report again after a reconnect, without holding up the connection. */
export const refreshUsageReports = (queryClient: QueryClient): void => {
  void queryClient
    .refetchQueries({ queryKey: [USAGE_REPORT_KEY], type: "active" })
    .catch(() => undefined);
};
