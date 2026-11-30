import {
  type AgentRuntimes,
  isRuntimeConfiguredAndEnabled,
  jsonValuesEqual,
  type RuntimeKind,
  type UsageRangeInput,
  type UsageReport,
} from "@openducktor/contracts";
import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { describeRemoteConnectionFailure } from "@openducktor/frontend-core/lib/remote-connection-failure";
import { useMountedRef } from "@openducktor/frontend-core/lib/use-mounted-ref";
import { useSingleFlight } from "@openducktor/frontend-core/lib/use-single-flight";
import {
  clearPendingUsageRefresh,
  markUsageReportRefresh,
  pruneUsageReportsForRuntimes,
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
  /** True while Refresh reloads runtime settings or reads the report. */
  refreshFetching: boolean;
  refreshDisabled: boolean;
  /** True when the host does not know the Usage command. */
  unavailable: boolean;
  /** The parse progress of the host while a read parses new history. */
  progress: UsageProgressState | null;
  refetch: () => void;
};

const EMPTY_RUNTIMES: readonly RuntimeKind[] = [];

const enabledUsageRuntimes = (agentRuntimes: AgentRuntimes): RuntimeKind[] =>
  USAGE_RUNTIMES.filter((candidate) => isRuntimeConfiguredAndEnabled(agentRuntimes, candidate));

const resolveSelectedRuntime = (
  runtime: RuntimeKind | null,
  configuredRuntimes: readonly RuntimeKind[],
): RuntimeKind | null =>
  runtime !== null && configuredRuntimes.includes(runtime) ? runtime : null;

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
  const refreshFlight = useSingleFlight();
  const selectionEpochRef = useRef(0);
  const mountedRef = useMountedRef();

  const cancelPendingRefresh = () => {
    selectionEpochRef.current += 1;
    clearPendingUsageRefresh(queryClient);
    setRefreshErrorState(null);
  };

  const refresh = () => {
    if (!hasRuntimeSettingsSnapshot) {
      void refreshFlight.start(() => refreshRuntimeSettings()).catch(() => undefined);
      return;
    }
    void refreshFlight.start(async () => {
      const startEpoch = selectionEpochRef.current;
      try {
        setRefreshingSettings(true);
        setRefreshErrorState(null);
        await refreshRuntimeSettings();
        if (!mountedRef.current || selectionEpochRef.current !== startEpoch) return;
        const snapshot = queryClient.getQueryData(settingsSnapshotQueryOptions().queryKey);
        const nextRuntimes = snapshot
          ? enabledUsageRuntimes(snapshot.agentRuntimes)
          : configuredRuntimes;
        // When eligibility changed, AppRuntimeProvider commits the new runtime set and the page
        // reads the new query key once with refresh: true (preserved across automatic retries).
        if (!jsonValuesEqual(configuredRuntimes, nextRuntimes)) {
          markUsageReportRefresh(
            queryClient,
            { range, runtime: resolveSelectedRuntime(selectedRuntime, nextRuntimes) },
            nextRuntimes,
          );
          return;
        }
        refetchReport();
      } catch (cause: unknown) {
        if (!mountedRef.current || selectionEpochRef.current !== startEpoch) return;
        setRefreshErrorState({
          error:
            cause instanceof Error ? cause : new Error("Runtime settings could not be refreshed."),
          runtimes: configuredRuntimes,
        });
      } finally {
        setRefreshingSettings(false);
      }
    });
  };

  const refreshSettingsError =
    refreshErrorState && jsonValuesEqual(refreshErrorState.runtimes, configuredRuntimes)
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
  const configuredRuntimesKey = hasRuntimeSettingsSnapshot
    ? enabledUsageRuntimes(agentRuntimes).join(",")
    : "";
  const configuredRuntimes = useMemo(() => {
    if (!configuredRuntimesKey) return EMPTY_RUNTIMES;
    const enabled = new Set(configuredRuntimesKey.split(","));
    return USAGE_RUNTIMES.filter((candidate) => enabled.has(candidate));
  }, [configuredRuntimesKey]);
  const selectedRuntime = resolveSelectedRuntime(runtime, configuredRuntimes);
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
      refetchReport: () => void query.refetch(),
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
