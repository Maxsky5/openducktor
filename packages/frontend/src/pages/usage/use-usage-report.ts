import {
  type AggregateUsageReport,
  type RunnerSummary,
  jsonValuesEqual,
  type RuntimeKind,
  type UsageRangeInput,
  type UsageReportReadInput,
  type UsageReport,
  type UsageSource,
} from "@openducktor/contracts";
import { useUsageScope, type UsageScope } from "./use-usage-scope";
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
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { runnerOfId, USAGE_RUNTIMES } from "./usage-format";
import { type UsageProgressState, useUsageProgress } from "./use-usage-progress";

/** What the page shows of the selection, report, and runtime-settings state. */
export type UsageReportState = {
  /** The enabled and configured runtimes of the host, in display order. */
  configuredRuntimes: readonly RuntimeKind[];
  /** Known usage sources from the host when multiple profiles/folders exist. */
  usageSources: readonly UsageSource[];
  /** The applied date range of the report. */
  range: UsageRangeInput;
  /** The active runtime filter, cleared to null when that runtime is disabled or unconfigured. */
  selectedRuntime: RuntimeKind | null;
  /** The active usage source filter when filtering by a specific history folder/profile set. */
  selectedSourceId: string | null;
  selectRange: (nextRange: UsageRangeInput) => void;
  selectRuntime: (nextRuntime: RuntimeKind | null) => void;
  selectSource: (nextSourceId: string | null, runtimeKind: RuntimeKind | null) => void;
  /** The registered runners. */
  runners: readonly RunnerSummary[];
  /** The runner that the report is limited to, or null for all runners. */
  selectedRunnerId: string | null;
  selectRunner: (nextRunnerId: string | null) => void;
  /** The total of each runner of the report. */
  byRunner: NonNullable<AggregateUsageReport["byRunner"]>;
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

type SelectedUsageSource = {
  id: string;
  runtimeKind: RuntimeKind;
};

const resolveSelectedRuntime = (
  runtime: RuntimeKind | null,
  configuredRuntimes: readonly RuntimeKind[],
): RuntimeKind | null =>
  runtime !== null && configuredRuntimes.includes(runtime) ? runtime : null;

type ReconciledUsageSelection = {
  runtime: RuntimeKind | null;
  sourceId: string | null;
};

export const reconcileUsageSelection = (
  runtime: RuntimeKind | null,
  selectedSource: SelectedUsageSource | null,
  configuredRuntimes: readonly RuntimeKind[],
  authoritativeSources: readonly UsageSource[] | undefined,
): ReconciledUsageSelection => {
  if (selectedSource !== null) {
    if (!configuredRuntimes.includes(selectedSource.runtimeKind)) {
      return { runtime: null, sourceId: null };
    }
    if (authoritativeSources && !authoritativeSources.some(({ id }) => id === selectedSource.id)) {
      return { runtime: null, sourceId: null };
    }
    return { runtime: selectedSource.runtimeKind, sourceId: selectedSource.id };
  }
  return { runtime: resolveSelectedRuntime(runtime, configuredRuntimes), sourceId: null };
};

/** The selected runner while it is registered. */
const registeredRunnerId = (
  runnerId: string | null,
  registered: readonly RunnerSummary[],
): string | null => (registered.some((runner) => runner.runnerId === runnerId) ? runnerId : null);

/** The runtimes and sources that the menu offers: those of the selected runner, or all. */
const offeredByRunner = (
  runnerId: string | null,
  runtimes: readonly RuntimeKind[],
  sources: readonly UsageSource[] | undefined,
) => {
  if (runnerId === null || !sources) return { runtimes, sources };
  const own = sources.filter((source) => runnerOfId(source.id) === runnerId);
  return {
    runtimes: runtimes.filter((runtime) => own.some((source) => source.runtimeKind === runtime)),
    sources: own,
  };
};

const buildReportReadInput = (
  range: UsageRangeInput,
  runtime: RuntimeKind | null,
  usageSourceId: string | null,
  runnerId: string | null,
): UsageReportReadInput => {
  const input: UsageReportReadInput = { range, runtime };
  if (usageSourceId !== null) {
    input.usageSourceId = usageSourceId;
  }
  if (runnerId !== null) {
    input.targetRunnerId = runnerId;
  }
  return input;
};

const useUsageRefresh = ({
  hasRuntimeSettingsSnapshot,
  configuredRuntimes,
  sourceScopeKey,
  range,
  selectedRuntime,
  selectedSource,
  selectedRunnerId,
  refreshRuntimeSettings,
  refetchReport,
}: {
  hasRuntimeSettingsSnapshot: boolean;
  configuredRuntimes: readonly RuntimeKind[];
  sourceScopeKey: string;
  range: UsageRangeInput;
  selectedRuntime: RuntimeKind | null;
  selectedSource: SelectedUsageSource | null;
  selectedRunnerId: string | null;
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
        const nextRuntimes = next?.runtimes ?? configuredRuntimes;
        const nextScopeKey = next?.key ?? sourceScopeKey;
        // When eligibility changes, the page reads the new query key once with refresh: true
        // (preserved across automatic retries).
        if (!jsonValuesEqual(configuredRuntimes, nextRuntimes) || nextScopeKey !== sourceScopeKey) {
          const nextRunnerId = next
            ? registeredRunnerId(selectedRunnerId, next.registered)
            : selectedRunnerId;
          const offered = offeredByRunner(nextRunnerId, nextRuntimes, next?.sources);
          const reconciled = reconcileUsageSelection(
            selectedRuntime,
            selectedSource,
            offered.runtimes,
            offered.sources,
          );
          markUsageReportRefresh(
            queryClient,
            buildReportReadInput(range, reconciled.runtime, reconciled.sourceId, nextRunnerId),
            nextRuntimes,
            nextScopeKey,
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
  const [range, setRange] = useState<UsageRangeInput>({ kind: "last_30_days" });
  const [runtime, setRuntime] = useState<RuntimeKind | null>(null);
  const [selectedSource, setSelectedSource] = useState<SelectedUsageSource | null>(null);
  const [runner, setRunner] = useState<string | null>(null);
  const selectedRunnerId = registeredRunnerId(runner, registered);

  const configuredRuntimesKey = hasRuntimeSettingsSnapshot ? runtimes.join(",") : "";
  const configuredRuntimes = useMemo(() => {
    if (!configuredRuntimesKey) return EMPTY_RUNTIMES;
    const enabled = new Set(configuredRuntimesKey.split(","));
    return USAGE_RUNTIMES.filter((candidate) => enabled.has(candidate));
  }, [configuredRuntimesKey]);
  const offered = offeredByRunner(selectedRunnerId, configuredRuntimes, hostUsageSources);
  const reconciledSelection = reconcileUsageSelection(
    runtime,
    selectedSource,
    offered.runtimes,
    offered.sources,
  );
  const selectedRuntime = reconciledSelection.runtime;
  const selectedSourceId = reconciledSelection.sourceId;
  useEffect(() => {
    if (!hasRuntimeSettingsSnapshot) return;
    if (runtime !== selectedRuntime) {
      setRuntime(selectedRuntime);
    }
    if (selectedSource !== null && selectedSourceId === null) {
      setSelectedSource(null);
    }
  }, [hasRuntimeSettingsSnapshot, runtime, selectedRuntime, selectedSource, selectedSourceId]);
  useEffect(() => {
    if (!hasRuntimeSettingsSnapshot) return;
    pruneUsageReportsForRuntimes(queryClient, configuredRuntimes, sourceScopeKey);
  }, [configuredRuntimes, hasRuntimeSettingsSnapshot, queryClient, sourceScopeKey]);

  const readInput = useMemo(
    () => buildReportReadInput(range, selectedRuntime, selectedSourceId, selectedRunnerId),
    [range, selectedRuntime, selectedSourceId, selectedRunnerId],
  );

  const query = useQuery({
    ...usageReportQueryOptions(readInput, configuredRuntimes, sourceScopeKey),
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
    selectedRunnerId,
  );
  const usageSources =
    offered.sources ??
    (reportSources && reportSources.length > 0
      ? reportSources
      : (progress?.progress.availableSources ?? EMPTY_SOURCES));
  const { refreshingSettings, refreshSettingsError, refresh, cancelPendingRefresh } =
    useUsageRefresh({
      hasRuntimeSettingsSnapshot,
      configuredRuntimes,
      sourceScopeKey,
      range,
      selectedRuntime,
      selectedSource,
      selectedRunnerId,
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
    setSelectedSource(null);
  };
  const selectSource = (nextSourceId: string | null, runtimeKind: RuntimeKind | null) => {
    cancelPendingRefresh();
    setRuntime(runtimeKind);
    setSelectedSource(
      nextSourceId !== null && runtimeKind !== null ? { id: nextSourceId, runtimeKind } : null,
    );
  };

  // A runtime or a source that the new runner does not have falls back to all runtimes.
  const selectRunner = (nextRunnerId: string | null) => {
    cancelPendingRefresh();
    setRunner(nextRunnerId);
  };

  return {
    configuredRuntimes: offered.runtimes,
    usageSources,
    range,
    selectedRuntime,
    selectedSourceId,
    selectRange,
    selectRuntime,
    selectSource,
    runners: registered,
    selectedRunnerId,
    selectRunner,
    byRunner: aggregate?.byRunner ?? EMPTY_BY_RUNNER,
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
