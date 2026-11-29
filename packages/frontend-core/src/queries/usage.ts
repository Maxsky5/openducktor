import type { RuntimeKind, UsageReportReadInput } from "@openducktor/contracts";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";

/**
 * The usage report of one selection. It stays until Refresh or an enabled-runtime change, which
 * reads it again. A newer selection cancels the read of the one before it on the host.
 */
const USAGE_REPORT_KEY = "usage-report";

/** True when a Usage report query key belongs to the given enabled runtime set. */
export const sameUsageReportRuntimes = (
  queryKey: readonly unknown[] | undefined,
  enabledRuntimes: readonly RuntimeKind[],
): boolean => {
  const keyRuntimes = queryKey?.[1];
  return (
    Array.isArray(keyRuntimes) &&
    keyRuntimes.length === enabledRuntimes.length &&
    keyRuntimes.every((runtime, index) => runtime === enabledRuntimes[index])
  );
};

/** Tracks an explicit refresh intent across a query-key change until the fetch succeeds. */
export type UsagePendingRefresh = {
  shouldRefresh: () => boolean;
  onRefreshed: () => void;
};

export const usageReportQueryOptions = (
  input: UsageReportReadInput,
  enabledRuntimes: readonly RuntimeKind[] = [],
  pendingRefresh?: UsagePendingRefresh,
) =>
  queryOptions({
    queryKey: [USAGE_REPORT_KEY, [...enabledRuntimes], input.range, input.runtime] as const,
    // A read of a selection that has a result is a refresh: it checks the history again. A new
    // selection can use a recent check of the host and answers from its index at once, unless an
    // explicit Refresh changed the eligible runtime set and handed off its refresh intent here.
    queryFn: async ({ client, queryKey, signal }) => {
      const fromPendingRefresh = pendingRefresh?.shouldRefresh() ?? false;
      const shouldRefresh = client.getQueryData(queryKey) !== undefined || fromPendingRefresh;
      const result = await connectionHost(client).usageReportRead(
        shouldRefresh ? { ...input, refresh: true } : input,
        signal,
      );
      if (fromPendingRefresh) pendingRefresh?.onRefreshed();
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
export const clearUsageReports = (queryClient: QueryClient): Promise<void> =>
  queryClient.resetQueries({ queryKey: [USAGE_REPORT_KEY] });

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
