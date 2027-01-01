import {
  type AggregateUsageReport,
  REMOTE_USAGE_RUNNERS_CAPABILITY,
  type RunnerSummary,
  jsonValuesEqual,
  type RuntimeKind,
  type UsageRangeInput,
  type UsageReport,
  type UsageSource,
} from "@openducktor/contracts";
import { useUsageScope, type UsageScope } from "./use-usage-scope";
import { describeRemoteConnectionFailure } from "@openducktor/frontend-core/lib/remote-connection-failure";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { useMountedRef } from "@openducktor/frontend-core/lib/use-mounted-ref";
import { useSingleFlight } from "@openducktor/frontend-core/lib/use-single-flight";
import {
  clearPendingUsageRefresh,
  markUsageReportRefresh,
  pruneUsageReportsForRuntimes,
  sameUsageReportRuntimes,
  usageReportQueryOptions,
} from "@openducktor/frontend-core/queries/usage";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { USAGE_RUNTIMES } from "./usage-format";
import { type UsageProgressState, useUsageProgress } from "./use-usage-progress";
import {
  resolveUsageSelection,
  type UsageChoice,
  usageReadInputOf,
  type UsageSelection,
  useUsageSelection,
} from "./use-usage-selection";

/** What the page shows of the selection, report, and runtime-settings state. */
export type UsageReportState = {
  /** The runtimes of the selected runner, or of all runners, in display order. */
  offeredRuntimes: readonly RuntimeKind[];
  /** Known usage sources from the host when multiple profiles/folders exist. */
  usageSources: readonly UsageSource[];
  /** The applied date range of the report. */
  range: UsageRangeInput;
  /** The active runtime filter, cleared to null when no runner in scope has that runtime. */
  selectedRuntime: RuntimeKind | null;
  /** The active usage source filter when filtering by a specific history folder/profile set. */
  selectedSourceId: string | null;
  selectRange: (nextRange: UsageRangeInput) => void;
  selectRuntime: (nextRuntime: RuntimeKind | null) => void;
  selectSource: (nextSourceId: string, runtimeKind: RuntimeKind) => void;
  /** True when the host can tell several registered runners apart: filter them, or answer early. */
  comparesRunners: boolean;
  /** The registered runners. */
  runners: readonly RunnerSummary[];
  /** The runner that the report is limited to, or null for all runners. */
  selectedRunnerId: string | null;
  selectRunner: (nextRunnerId: string | null) => void;
  /** The total of each runner of the report. */
  byRunner: NonNullable<AggregateUsageReport["byRunner"]>;
  /** The runners that the shown report leaves out because they still read. */
  pending: NonNullable<AggregateUsageReport["pending"]>;
  /** The result of the selection. A failed read of a new selection has none. */
  report: UsageReport | undefined;
  missing: AggregateUsageReport["missing"];
  filterErrors: string[];
  noResult: boolean;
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
const EMPTY_SOURCES: readonly UsageSource[] = [];
const EMPTY_BY_RUNNER: UsageReportState["byRunner"] = [];
const NONE_PENDING: UsageReportState["pending"] = [];

const useUsageRefresh = ({
  hasRuntimeSettingsSnapshot,
  configuredRuntimes,
  sourceScopeKey,
  selection,
  refreshRuntimeSettings,
  refetchReport,
}: {
  hasRuntimeSettingsSnapshot: boolean;
  configuredRuntimes: readonly RuntimeKind[];
  sourceScopeKey: string;
  selection: UsageSelection;
  refreshRuntimeSettings: () => Promise<UsageScope | void>;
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
        const next = await refreshRuntimeSettings();
        if (!mountedRef.current || selectionEpochRef.current !== startEpoch) return;
        // When eligibility changes, the page reads the new query key once with refresh: true
        // (preserved across automatic retries).
        if (
          next &&
          (!jsonValuesEqual(configuredRuntimes, next.runtimes) || next.key !== sourceScopeKey)
        ) {
          markUsageReportRefresh(
            queryClient,
            usageReadInputOf(resolveUsageSelection(selection, next)),
            next.runtimes,
            next.key,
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

const deriveUsageQueryView = (
  query: {
    data: UsageReport | undefined;
    error: Error | null;
    isFetching: boolean;
    isPlaceholderData: boolean;
  },
  refreshingSettings: boolean,
  refreshSettingsError: Error | null,
  hasRuntimeSettingsSnapshot: boolean,
  isLoadingRuntimeSettings: boolean,
  runtimeSettingsError: string | null,
) => {
  // A failed read of a new selection shows its error, not the result of another selection.
  const report = query.isPlaceholderData && !query.isFetching ? undefined : query.data;
  const settingsError =
    !hasRuntimeSettingsSnapshot && runtimeSettingsError !== null
      ? new Error(runtimeSettingsError)
      : refreshSettingsError;
  const unavailable =
    query.error !== null &&
    describeRemoteConnectionFailure(query.error).code === "function_unavailable";
  const refreshFetching =
    query.isFetching ||
    refreshingSettings ||
    (!hasRuntimeSettingsSnapshot && isLoadingRuntimeSettings);
  return {
    report,
    error: settingsError ?? query.error,
    loadingSelection: query.isPlaceholderData && query.isFetching,
    refreshFetching,
    refreshDisabled: refreshFetching || !hasRuntimeSettingsSnapshot || (!report && unavailable),
    unavailable,
  };
};

/**
 * Coordinates the Usage page's selection, runtime-settings availability, cached report query,
 * live parse progress, and Refresh/Retry orchestration. Keeps the shown result while another
 * range or runtime loads for the same enabled runtime set, and discards prior results when
 * enabled runtimes or profile folders change.
 */
export const useUsageReport = (): UsageReportState => {
  const queryClient = useQueryClient();
  const {
    runtimes,
    sources: hostUsageSources,
    key: sourceScopeKey,
    registered,
    filterErrors,
    hasRuntimeSettingsSnapshot,
    isLoadingRuntimeSettings,
    runtimeSettingsError,
    refreshRuntimeSettings,
  } = useUsageScope();
  const configuredRuntimesKey = hasRuntimeSettingsSnapshot ? runtimes.join(",") : "";
  const configuredRuntimes = useMemo(() => {
    if (!configuredRuntimesKey) return EMPTY_RUNTIMES;
    const enabled = new Set(configuredRuntimesKey.split(","));
    return USAGE_RUNTIMES.filter((candidate) => enabled.has(candidate));
  }, [configuredRuntimesKey]);
  const canCompareRunners = useHostCapability(REMOTE_USAGE_RUNNERS_CAPABILITY);
  const comparesRunners = canCompareRunners && registered.length > 1;
  const { selection, choose } = useUsageSelection(
    { registered, runtimes: configuredRuntimes, sources: hostUsageSources },
    hasRuntimeSettingsSnapshot,
  );
  useEffect(() => {
    if (!hasRuntimeSettingsSnapshot) return;
    pruneUsageReportsForRuntimes(queryClient, configuredRuntimes, sourceScopeKey);
  }, [configuredRuntimes, hasRuntimeSettingsSnapshot, queryClient, sourceScopeKey]);

  /** True when a slow runner must not hold up the report of the others. */
  const readyRunners =
    comparesRunners && selection.runnerId === null && selection.sourceId === null;
  const query = useQuery({
    ...usageReportQueryOptions(
      { ...usageReadInputOf(selection), readyRunners },
      configuredRuntimes,
      sourceScopeKey,
    ),
    enabled: hasRuntimeSettingsSnapshot,
    placeholderData: (previousData, previousQuery) =>
      sameUsageReportRuntimes(previousQuery?.queryKey, configuredRuntimes, sourceScopeKey)
        ? previousData
        : undefined,
  });

  const aggregate = query.data;
  const reportSources = aggregate?.report?.sources;
  const progress = useUsageProgress(
    query.isFetching,
    configuredRuntimes,
    sourceScopeKey,
    selection.runnerId,
    readyRunners,
  );
  const usageSources =
    selection.offeredSources ??
    (reportSources && reportSources.length > 0
      ? reportSources
      : (progress?.progress.availableSources ?? EMPTY_SOURCES));
  const { refreshingSettings, refreshSettingsError, refresh, cancelPendingRefresh } =
    useUsageRefresh({
      hasRuntimeSettingsSnapshot,
      configuredRuntimes,
      sourceScopeKey,
      selection,
      refreshRuntimeSettings,
      refetchReport: () => void query.refetch(),
    });

  const change = (next: Partial<UsageChoice>) => {
    cancelPendingRefresh();
    choose(next);
  };

  return {
    offeredRuntimes: selection.offeredRuntimes,
    usageSources,
    range: selection.range,
    selectedRuntime: selection.runtime,
    selectedSourceId: selection.sourceId,
    selectRange: (range) => change({ range }),
    selectRuntime: (runtime) => change({ runtime, sourceId: null }),
    selectSource: (sourceId, runtime) => change({ runtime, sourceId }),
    comparesRunners,
    runners: registered,
    selectedRunnerId: selection.runnerId,
    selectRunner: (runnerId) => change({ runnerId }),
    byRunner: aggregate?.byRunner ?? EMPTY_BY_RUNNER,
    pending: (query.isFetching && aggregate?.pending) || NONE_PENDING,
    noResult: aggregate?.report === null,
    missing: aggregate?.missing ?? [],
    filterErrors,
    ...deriveUsageQueryView(
      {
        data: aggregate?.report ?? undefined,
        error: query.error,
        isPlaceholderData: query.isPlaceholderData,
        isFetching: query.isFetching,
      },
      refreshingSettings,
      refreshSettingsError,
      hasRuntimeSettingsSnapshot,
      isLoadingRuntimeSettings,
      runtimeSettingsError,
    ),
    progress,
    refetch: refresh,
  };
};
