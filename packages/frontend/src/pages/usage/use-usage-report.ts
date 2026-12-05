import {
  type AgentRuntimes,
  isRuntimeConfiguredAndEnabled,
  isRuntimeProfileConfiguredAndEnabled,
  jsonValuesEqual,
  type RuntimeKind,
  type RuntimeProfileSettings,
  type SettingsSnapshot,
  type UsageRangeInput,
  type UsageReport,
  type UsageReportReadInput,
  type UsageSource,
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
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { USAGE_RUNTIMES } from "./usage-format";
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
const EMPTY_SOURCES: readonly UsageSource[] = [];

const enabledUsageRuntimes = (
  agentRuntimes: AgentRuntimes,
  runtimeProfiles?: readonly RuntimeProfileSettings[] | undefined,
): RuntimeKind[] => {
  if (runtimeProfiles && runtimeProfiles.length > 0) {
    const enabledKinds = new Set(
      runtimeProfiles
        .filter((profile) => isRuntimeProfileConfiguredAndEnabled(profile))
        .map((profile) => profile.runtimeKind),
    );
    return USAGE_RUNTIMES.filter((candidate) => enabledKinds.has(candidate));
  }
  return USAGE_RUNTIMES.filter((candidate) =>
    isRuntimeConfiguredAndEnabled(agentRuntimes, candidate),
  );
};

type SelectedUsageSource = {
  id: string;
  runtimeKind: RuntimeKind;
};

const usageSourcesScopeKey = (usageSources: readonly UsageSource[] | undefined): string => {
  if (!usageSources || usageSources.length === 0) return "";
  return usageSources
    .map((source) => `${source.runtimeKind}:${source.id}:${source.runtimeProfileNames.join(",")}`)
    .toSorted()
    .join("|");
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
  fallbackSources: readonly UsageSource[],
): ReconciledUsageSelection => {
  if (selectedSource !== null) {
    if (!configuredRuntimes.includes(selectedSource.runtimeKind)) {
      return { runtime: null, sourceId: null };
    }
    const eligibleSources = authoritativeSources ?? fallbackSources;
    const hasSourceInventory = authoritativeSources !== undefined || fallbackSources.length > 0;
    if (hasSourceInventory && !eligibleSources.some((source) => source.id === selectedSource.id)) {
      return { runtime: null, sourceId: null };
    }
    return { runtime: selectedSource.runtimeKind, sourceId: selectedSource.id };
  }
  return { runtime: resolveSelectedRuntime(runtime, configuredRuntimes), sourceId: null };
};

const buildReportReadInput = (
  range: UsageRangeInput,
  runtime: RuntimeKind | null,
  usageSourceId: string | null,
): UsageReportReadInput => {
  const input: UsageReportReadInput = { range, runtime };
  if (usageSourceId !== null) {
    input.usageSourceId = usageSourceId;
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
  fallbackSources,
  refreshRuntimeSettings,
  refetchReport,
}: {
  hasRuntimeSettingsSnapshot: boolean;
  configuredRuntimes: readonly RuntimeKind[];
  sourceScopeKey: string;
  range: UsageRangeInput;
  selectedRuntime: RuntimeKind | null;
  selectedSource: SelectedUsageSource | null;
  fallbackSources: readonly UsageSource[];
  refreshRuntimeSettings: () => Promise<SettingsSnapshot | void>;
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
        const snapshot = (await refreshRuntimeSettings()) ?? null;
        if (!mountedRef.current || selectionEpochRef.current !== startEpoch) return;
        const nextRuntimes = snapshot
          ? enabledUsageRuntimes(snapshot.agentRuntimes, snapshot.runtimeProfiles)
          : configuredRuntimes;
        const nextScopeKey = snapshot
          ? usageSourcesScopeKey(snapshot.usageSources)
          : sourceScopeKey;
        // When eligibility changed, AppRuntimeProvider commits the new runtime set and the page
        // reads the new query key once with refresh: true (preserved across automatic retries).
        if (!jsonValuesEqual(configuredRuntimes, nextRuntimes) || nextScopeKey !== sourceScopeKey) {
          const reconciled = reconcileUsageSelection(
            selectedRuntime,
            selectedSource,
            nextRuntimes,
            snapshot?.usageSources,
            nextScopeKey === sourceScopeKey ? fallbackSources : EMPTY_SOURCES,
          );
          markUsageReportRefresh(
            queryClient,
            buildReportReadInput(range, reconciled.runtime, reconciled.sourceId),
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
    agentRuntimes,
    runtimeProfiles,
    usageSources: hostUsageSources,
    hasRuntimeSettingsSnapshot,
    isLoadingRuntimeSettings,
    runtimeSettingsError,
    refreshRuntimeSettings,
  } = useRuntimeAvailabilityContext();
  const [range, setRange] = useState<UsageRangeInput>({ kind: "last_30_days" });
  const [runtime, setRuntime] = useState<RuntimeKind | null>(null);
  const [selectedSource, setSelectedSource] = useState<SelectedUsageSource | null>(null);

  const configuredRuntimesKey = hasRuntimeSettingsSnapshot
    ? enabledUsageRuntimes(agentRuntimes, runtimeProfiles).join(",")
    : "";
  const sourceScopeKey = hasRuntimeSettingsSnapshot ? usageSourcesScopeKey(hostUsageSources) : "";
  const configuredRuntimes = useMemo(() => {
    if (!configuredRuntimesKey) return EMPTY_RUNTIMES;
    const enabled = new Set(configuredRuntimesKey.split(","));
    return USAGE_RUNTIMES.filter((candidate) => enabled.has(candidate));
  }, [configuredRuntimesKey]);
  const reconciledSelection = reconcileUsageSelection(
    runtime,
    selectedSource,
    configuredRuntimes,
    hostUsageSources,
    EMPTY_SOURCES,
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
    () => buildReportReadInput(range, selectedRuntime, selectedSourceId),
    [range, selectedRuntime, selectedSourceId],
  );

  const query = useQuery({
    ...usageReportQueryOptions(readInput, configuredRuntimes, sourceScopeKey),
    enabled: hasRuntimeSettingsSnapshot,
    placeholderData: (previousData, previousQuery) =>
      sameUsageReportRuntimes(previousQuery?.queryKey, configuredRuntimes, sourceScopeKey)
        ? previousData
        : undefined,
  });

  const reportSources = query.data?.sources;
  const progress = useUsageProgress(query.isFetching, configuredRuntimes);
  const usageSources =
    hostUsageSources ??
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
      fallbackSources: reportSources ?? EMPTY_SOURCES,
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

  return {
    configuredRuntimes,
    usageSources,
    range,
    selectedRuntime,
    selectedSourceId,
    selectRange,
    selectRuntime,
    selectSource,
    ...deriveUsageQueryView(
      query,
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
