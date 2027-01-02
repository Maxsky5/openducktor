import { useRunnerSelection } from "../../queries/runners";
import {
  DEFAULT_AGENT_RUNTIMES,
  type RuntimeDescriptor,
  type SettingsSnapshot,
} from "@openducktor/contracts";
import type {
  AgentFileSearchResult,
  AgentRuntimeCatalog,
  RuntimeWorkingDirectoryRef,
} from "@openducktor/core";
import { useQuery } from "@tanstack/react-query";
import { createElement, type PropsWithChildren, type ReactElement, useMemo, useState } from "react";
import { getAvailableRuntimeDefinitions } from "../../lib/agent-runtime";
import { errorMessage } from "../../lib/errors";
import {
  ActiveWorkspaceContext,
  type ActiveWorkspaceContextValue,
  RuntimeDefinitionsContext,
  type RuntimeDefinitionsContextValue,
  type RuntimeSettings,
} from "../app-state-contexts";
import { runtimeDefinitionsQueryOptions } from "../../queries/runtime";
import type { RuntimeCatalogRef } from "../../queries/runtime-catalog";
import { settingsSnapshotQueryOptions } from "../../queries/workspace";

// The provider renders the whole app, so it follows only the settings that it shares.
const readRuntimeSettings = ({
  agentRuntimes,
  runtimeProfiles,
  usageSources,
}: SettingsSnapshot): RuntimeSettings => ({ agentRuntimes, runtimeProfiles, usageSources });

type AppRuntimeProviderProps = PropsWithChildren<{
  loadRepoRuntimeCatalog: (runtimeRef: RuntimeCatalogRef) => Promise<AgentRuntimeCatalog>;
  loadRepoRuntimeFileSearch: (
    runtimeRef: RuntimeWorkingDirectoryRef,
    query: string,
  ) => Promise<AgentFileSearchResult[]>;
}>;

export function AppRuntimeProvider({
  children,
  loadRepoRuntimeCatalog,
  loadRepoRuntimeFileSearch,
}: AppRuntimeProviderProps): ReactElement {
  const [activeWorkspace, setActiveWorkspace] =
    useState<ActiveWorkspaceContextValue["activeWorkspace"]>(null);
  const selection = useRunnerSelection();
  const {
    data: runtimeDefinitions = [],
    error,
    isPending: isLoadingRuntimeDefinitions,
    refetch,
  } = useQuery(runtimeDefinitionsQueryOptions());
  const {
    data: runtimeSettings,
    error: settingsSnapshotError,
    isFetching: isFetchingRuntimeSettings,
    refetch: refetchRuntimeSettings,
  } = useQuery({
    ...settingsSnapshotQueryOptions(
      selection.ready && selection.list?.runners.length !== 1 ? selection.runnerId : null,
    ),
    select: readRuntimeSettings,
  });

  const activeWorkspaceValue = useMemo<ActiveWorkspaceContextValue>(
    () => ({
      activeWorkspace,
      setActiveWorkspace,
    }),
    [activeWorkspace],
  );

  const runtimeDefinitionsError = error ? errorMessage(error) : null;
  const runtimeSettingsError = settingsSnapshotError ? errorMessage(settingsSnapshotError) : null;
  const agentRuntimes = runtimeSettings?.agentRuntimes ?? DEFAULT_AGENT_RUNTIMES;
  const runtimeProfiles = runtimeSettings?.runtimeProfiles;
  const usageSources = runtimeSettings?.usageSources;
  const hasSettingsSnapshot = runtimeSettings !== undefined;
  // The settings load while no snapshot exists, also on a retry after an error. A refresh of a
  // loaded snapshot keeps this value, so it does not render every reader of the runtime context.
  const isLoadingRuntimeSettings = isFetchingRuntimeSettings && !hasSettingsSnapshot;
  const availableRuntimeDefinitions = useMemo(
    () =>
      hasSettingsSnapshot
        ? getAvailableRuntimeDefinitions({ runtimeDefinitions, agentRuntimes, runtimeProfiles })
        : [],
    [agentRuntimes, hasSettingsSnapshot, runtimeDefinitions, runtimeProfiles],
  );

  const runtimeDefinitionsValue = useMemo<RuntimeDefinitionsContextValue>(
    () => ({
      runtimeDefinitions,
      availableRuntimeDefinitions,
      agentRuntimes,
      runtimeProfiles,
      usageSources,
      isLoadingRuntimeDefinitions,
      runtimeDefinitionsError,
      refreshRuntimeDefinitions: async (): Promise<RuntimeDescriptor[]> => {
        const refreshResult = await refetch();
        if (refreshResult.error) {
          throw refreshResult.error;
        }
        return refreshResult.data ?? [];
      },
      isLoadingRuntimeSettings,
      runtimeSettingsError,
      hasRuntimeSettingsSnapshot: hasSettingsSnapshot,
      refreshRuntimeSettings: async (): Promise<RuntimeSettings | void> => {
        const refreshResult = await refetchRuntimeSettings();
        if (refreshResult.error) {
          throw refreshResult.error;
        }
        return refreshResult.data;
      },
      loadRepoRuntimeCatalog,
      loadRepoRuntimeFileSearch,
    }),
    [
      agentRuntimes,
      availableRuntimeDefinitions,
      loadRepoRuntimeCatalog,
      loadRepoRuntimeFileSearch,
      isLoadingRuntimeDefinitions,
      isLoadingRuntimeSettings,
      hasSettingsSnapshot,
      refetch,
      refetchRuntimeSettings,
      runtimeDefinitions,
      runtimeDefinitionsError,
      runtimeProfiles,
      runtimeSettingsError,
      usageSources,
    ],
  );

  return createElement(
    ActiveWorkspaceContext.Provider,
    { value: activeWorkspaceValue },
    createElement(RuntimeDefinitionsContext.Provider, { value: runtimeDefinitionsValue }, children),
  );
}
