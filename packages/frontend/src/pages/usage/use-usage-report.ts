import type { RuntimeKind, UsageReport, UsageReportReadInput } from "@openducktor/contracts";
import { describeRemoteConnectionFailure } from "@openducktor/frontend-core/lib/remote-connection-failure";
import {
  pruneUsageReportsForRuntimes,
  sameUsageReportRuntimes,
  type UsagePendingRefresh,
  usageReportQueryOptions,
} from "@openducktor/frontend-core/queries/usage";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { type UsageProgressState, useUsageProgress } from "./use-usage-progress";

/** What the page shows of the report of one selection. */
export type UsageReportState = {
  /** The result of the selection. A failed read of a new selection has none. */
  report: UsageReport | undefined;
  error: Error | null;
  /** True while a new selection loads and the page keeps the result of the one before it. */
  loadingSelection: boolean;
  fetching: boolean;
  /** True when the host does not know the Usage command. */
  unavailable: boolean;
  /** The parse progress of the host while a read parses new history. */
  progress: UsageProgressState | null;
  refetch: () => void;
};

/**
 * The report of a selection for the current enabled runtime set. A new date range or runtime
 * filter keeps the shown result, marked as loading, only while the enabled runtime set stays the
 * same. When the enabled runtime set changes, results from the previous set are discarded at once.
 */
export const useUsageReport = (
  selection: UsageReportReadInput,
  enabledRuntimes: readonly RuntimeKind[],
  enabled = true,
  pendingRefresh?: UsagePendingRefresh,
): UsageReportState => {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    pruneUsageReportsForRuntimes(queryClient, enabledRuntimes);
  }, [enabled, enabledRuntimes, queryClient]);
  const query = useQuery({
    ...usageReportQueryOptions(selection, enabledRuntimes, pendingRefresh),
    enabled,
    placeholderData: (previousData, previousQuery) =>
      sameUsageReportRuntimes(previousQuery?.queryKey, enabledRuntimes) ? previousData : undefined,
  });
  const progress = useUsageProgress(query.isFetching, enabledRuntimes);
  const { error } = query;
  return {
    // A failed read of a new selection shows its error, not the result of another selection.
    report: query.isPlaceholderData && !query.isFetching ? undefined : query.data,
    error,
    loadingSelection: query.isPlaceholderData && query.isFetching,
    fetching: query.isFetching,
    // A host without Usage refuses the command that it does not know.
    unavailable:
      error !== null && describeRemoteConnectionFailure(error).code === "function_unavailable",
    progress,
    refetch: () => {
      if (!enabled) return;
      void query.refetch();
    },
  };
};
