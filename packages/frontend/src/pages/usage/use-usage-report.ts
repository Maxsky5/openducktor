import {
  type AgentRuntimes,
  isRuntimeConfiguredAndEnabled,
  type RuntimeKind,
  type UsageRangeInput,
  type UsageReport,
} from "@openducktor/contracts";
import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { describeRemoteConnectionFailure } from "@openducktor/frontend-core/lib/remote-connection-failure";
import {
  clearPendingUsageRefresh,
  markUsageReportRefresh,
  pruneUsageReportsForRuntimes,
  sameRuntimeList,
  sameUsageReportRuntimes,
  usageReportQueryOptions,
} from "@openducktor/frontend-core/queries/usage";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { USAGE_RUNTIMES } from "./usage-format";
import { type UsageProgressState, useUsageProgress } from "./use-usage-progress";

/** What the page shows of the selection, report, and runtime-settings state. */
export type UsageReportState = {
  /** The enabled and configured runtimes of the host, in display order. */
  configuredRuntimes: readonly RuntimeKind[];
  /** The applied date range of the report. */
  range: UsageRangeInput;
  /** The active runtime filter, cleared to null when that runtime is disabled or unconfigured. */
  selectedRuntime: RuntimeKind | null;
  selectRange: (nextRange: UsageRangeInput) => void;
  selectRuntime: (nextRuntime: RuntimeKind | null) => void;
  /** The result of the selection. A failed read of a new selection has none. */
  report: UsageReport | undefined;
  error: Error | null;
  /** True while a new selection loads and the page keeps the result of the one before it. */
  loadingSelection: boolean;
  fetching: boolean;
  /** True while Refresh reloads runtime settings or reads the report. */
  refreshFetching: boolean;
  refreshDisabled: boolean;
  /** True when the host does not know the Usage command. */
  unavailable: boolean;
  /** The parse progress of the host while a read parses new history. */
  progress: UsageProgressState | null;
  refetch: () => void;
};

const enabledUsageRuntimes = (agentRuntimes: AgentRuntimes): RuntimeKind[] =>
  USAGE_RUNTIMES.filter((candidate) => isRuntimeConfiguredAndEnabled(agentRuntimes, candidate));

const useUsageRefresh = ({
  hasRuntimeSettingsSnapshot,
  configuredRuntimes,
  range,
  selectedRuntime,
  refreshRuntimeSettings,
  refetchReport,
}: {
  hasRuntimeSettingsSnapshot: boolean;
  configuredRuntimes: readonly RuntimeKind[];
  range: UsageRangeInput;
  selectedRuntime: RuntimeKind | null;
  refreshRuntimeSettings: () => Promise<void>;
  refetchReport: () => void;
}) => {
  const queryClient = useQueryClient();
  const [refreshingSettings, setRefreshingSettings] = useState(false);
  const [refreshErrorState, setRefreshErrorState] = useState<{
    error: Error;
    runtimes: readonly RuntimeKind[];
  } | null>(null);
  const refreshingRef = useRef(false);
  const selectionEpochRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const cancelPendingRefresh = () => {
    selectionEpochRef.current += 1;
    clearPendingUsageRefresh(queryClient);
    setRefreshErrorState(null);
  };

  const refresh = () => {
    if (refreshingRef.current) return;
    if (!hasRuntimeSettingsSnapshot) {
      void refreshRuntimeSettings().catch(() => undefined);
      return;
    }
    const startEpoch = selectionEpochRef.current;
    refreshingRef.current = true;
    setRefreshingSettings(true);
    setRefreshErrorState(null);
    void refreshRuntimeSettings()
      .then(() => {
        if (!mountedRef.current || selectionEpochRef.current !== startEpoch) return;
        const snapshot = queryClient.getQueryData(settingsSnapshotQueryOptions().queryKey);
        const nextRuntimes = snapshot
          ? enabledUsageRuntimes(snapshot.agentRuntimes)
          : configuredRuntimes;
        // When eligibility changed, AppRuntimeProvider commits the new runtime set and the page
        // reads the new query key once with refresh: true (preserved across automatic retries).
        if (!sameRuntimeList(configuredRuntimes, nextRuntimes)) {
          const nextRuntime =
            selectedRuntime !== null && nextRuntimes.includes(selectedRuntime)
              ? selectedRuntime
              : null;
          markUsageReportRefresh(queryClient, { range, runtime: nextRuntime }, nextRuntimes);
          return;
        }
        refetchReport();
      })
      .catch((cause: unknown) => {
        if (!mountedRef.current || selectionEpochRef.current !== startEpoch) return;
        setRefreshErrorState({
          error:
            cause instanceof Error ? cause : new Error("Runtime settings could not be refreshed."),
          runtimes: configuredRuntimes,
        });
      })
      .finally(() => {
        refreshingRef.current = false;
        if (mountedRef.current) setRefreshingSettings(false);
      });
  };

  const refreshSettingsError =
    refreshErrorState && sameRuntimeList(refreshErrorState.runtimes, configuredRuntimes)
      ? refreshErrorState.error
      : null;

  return { refreshingSettings, refreshSettingsError, refresh, cancelPendingRefresh };
};

const deriveUsageReportState = ({
  data,
  isPlaceholderData,
  isFetching,
  queryError,
  hasRuntimeSettingsSnapshot,
  isLoadingRuntimeSettings,
  runtimeSettingsError,
  refreshingSettings,
  refreshSettingsError,
}: {
  data: UsageReport | undefined;
  isPlaceholderData: boolean;
  isFetching: boolean;
  queryError: Error | null;
  hasRuntimeSettingsSnapshot: boolean;
  isLoadingRuntimeSettings: boolean;
  runtimeSettingsError: string | null;
  refreshingSettings: boolean;
  refreshSettingsError: Error | null;
}) => {
  // A failed read of a new selection shows its error, not the result of another selection.
  const report = isPlaceholderData && !isFetching ? undefined : data;
  const settingsError =
    !hasRuntimeSettingsSnapshot && runtimeSettingsError !== null
      ? new Error(runtimeSettingsError)
      : refreshSettingsError;
  const unavailable =
    queryError !== null &&
    describeRemoteConnectionFailure(queryError).code === "function_unavailable";
  const refreshFetching =
    isFetching || refreshingSettings || (!hasRuntimeSettingsSnapshot && isLoadingRuntimeSettings);
  const refreshDisabled =
    refreshFetching || !hasRuntimeSettingsSnapshot || (!report && unavailable);
  return {
    report,
    error: settingsError ?? queryError,
    loadingSelection: isPlaceholderData && isFetching,
    fetching: isFetching,
    refreshFetching,
    refreshDisabled,
    unavailable,
  };
};

/**
 * Coordinates the Usage page's selection, runtime-settings availability, cached report query,
 * live parse progress, and Refresh/Retry orchestration. Keeps the shown result while another
 * range or runtime loads for the same enabled runtime set, and discards prior results when
 * enabled runtimes change.
 */
export const useUsageReport = (): UsageReportState => {
  const queryClient = useQueryClient();
  const {
    agentRuntimes,
    hasRuntimeSettingsSnapshot,
    isLoadingRuntimeSettings,
    runtimeSettingsError,
    refreshRuntimeSettings,
  } = useRuntimeAvailabilityContext();
  const [range, setRange] = useState<UsageRangeInput>({ kind: "last_30_days" });
  const [runtime, setRuntime] = useState<RuntimeKind | null>(null);
  const configuredRuntimes = useMemo(
    () => (hasRuntimeSettingsSnapshot ? enabledUsageRuntimes(agentRuntimes) : []),
    [agentRuntimes, hasRuntimeSettingsSnapshot],
  );
  const selectedRuntime = runtime !== null && configuredRuntimes.includes(runtime) ? runtime : null;
  useEffect(() => {
    if (hasRuntimeSettingsSnapshot && runtime !== null && !configuredRuntimes.includes(runtime)) {
      setRuntime(null);
    }
  }, [configuredRuntimes, hasRuntimeSettingsSnapshot, runtime]);
  useEffect(() => {
    if (!hasRuntimeSettingsSnapshot) return;
    pruneUsageReportsForRuntimes(queryClient, configuredRuntimes);
  }, [configuredRuntimes, hasRuntimeSettingsSnapshot, queryClient]);

  const query = useQuery({
    ...usageReportQueryOptions({ range, runtime: selectedRuntime }, configuredRuntimes),
    enabled: hasRuntimeSettingsSnapshot,
    placeholderData: (previousData, previousQuery) =>
      sameUsageReportRuntimes(previousQuery?.queryKey, configuredRuntimes)
        ? previousData
        : undefined,
  });
  const progress = useUsageProgress(query.isFetching, configuredRuntimes);
  const { refreshingSettings, refreshSettingsError, refresh, cancelPendingRefresh } =
    useUsageRefresh({
      hasRuntimeSettingsSnapshot,
      configuredRuntimes,
      range,
      selectedRuntime,
      refreshRuntimeSettings,
      refetchReport: () => {
        if (hasRuntimeSettingsSnapshot) void query.refetch();
      },
    });

  const selectRange = (nextRange: UsageRangeInput) => {
    cancelPendingRefresh();
    setRange(nextRange);
  };
  const selectRuntime = (nextRuntime: RuntimeKind | null) => {
    cancelPendingRefresh();
    setRuntime(nextRuntime);
  };

  return {
    configuredRuntimes,
    range,
    selectedRuntime,
    selectRange,
    selectRuntime,
    ...deriveUsageReportState({
      data: query.data,
      isPlaceholderData: query.isPlaceholderData,
      isFetching: query.isFetching,
      queryError: query.error,
      hasRuntimeSettingsSnapshot,
      isLoadingRuntimeSettings,
      runtimeSettingsError,
      refreshingSettings,
      refreshSettingsError,
    }),
    progress,
    refetch: refresh,
  };
};
