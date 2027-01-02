import {
  RUNNER_MODEL_CHOICES_CAPABILITY,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RunnerId,
  type RunnerSummary,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { type AgentModelCatalog, catalogEntries } from "@openducktor/core";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useRuntimeDefinitionsContext } from "../app-state/app-state-contexts";
import { useHostClient } from "../connection/client-connection-react";
import { readRuntimeProfileReadiness } from "../lib/runtime-readiness";
import { useSharedValue } from "../lib/use-shared-value";
import { retryCatalogRead, runnerPreviewQueryOptions } from "../queries/runtime-catalog";
import {
  catalogReads,
  deriveActiveRuntimeProfileTargets,
  PREVIEW_READINESS,
  type RuntimeModelCatalogQueryResource,
  sourceQueryOptions,
  toRuntimeModelCatalogResource,
} from "../queries/use-runtime-model-catalogs";
import { useOptionalHostRuntimeStatusDirectory } from "../sessions/session-contexts";
import type { RunnerRuntimes } from "./model-list";
import { useReportedProfiles } from "./use-reported-profiles";
import { catalogCheckout } from "../workspaces/workspace-runner";

/** True when the host can preview the models of a runner that has no repository. */
export const readsServerChoices = ({ capabilities }: RunnerSummary): boolean =>
  capabilities.includes(RUNNER_MODEL_CHOICES_CAPABILITY);

/** The catalog resource of one runtime profile on one runner. */
export type RunnerCatalogResource = RuntimeModelCatalogQueryResource & { runnerId: RunnerId };

/**
 * The model catalogs of every online runner, and the runtimes that each one can use. The catalogs of
 * a runner with a repository come from its runtimes. Another runner previews its models in its home
 * folder. An older runner without a repository is in no result. Neither is a runner that reported no
 * runtimes yet, which `pendingRunnerIds` names while its first report can still come.
 */
export function useRunnerModelCatalogs(
  runners: readonly RunnerSummary[],
  workspaces: readonly WorkspaceRecord[],
) {
  const client = useQueryClient();
  const host = useHostClient();
  const { isLoadingRuntimeDefinitions, loadRepoRuntimeCatalog, runtimeDefinitions } =
    useRuntimeDefinitionsContext();
  const directory = useOptionalHostRuntimeStatusDirectory();
  const reportedProfiles = useReportedProfiles();
  const reported = useMemo(() => {
    const active = workspaces.find((workspace) => workspace.isActive) ?? null;
    return runners.flatMap((runner) => {
      const { runnerId } = runner;
      // A runner that did not report its runtimes yet is in no result.
      const profiles = reportedProfiles(runner);
      if (!profiles || !directory) return [];
      const checkout = catalogCheckout(runnerId, workspaces, active);
      if (!checkout && !readsServerChoices(runner)) return [];
      const status = directory.forRunner(runnerId);
      const targets = deriveActiveRuntimeProfileTargets(
        profiles,
        runtimeDefinitions.map(({ kind }) => kind),
      ).map(({ runtimeKind, runtimeProfileId, executablePath }) => {
        return {
          runnerId,
          runtimeKind,
          runtimeProfileId,
          ...(checkout
            ? {
                readiness: readRuntimeProfileReadiness(
                  status,
                  RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind],
                  runtimeProfileId,
                ),
                options: sourceQueryOptions(
                  checkout,
                  { runtimeKind, runtimeProfileId },
                  { loadRuntimeCatalog: loadRepoRuntimeCatalog },
                ),
              }
            : {
                readiness: PREVIEW_READINESS,
                options: runnerPreviewQueryOptions(
                  host,
                  runnerId,
                  runtimeKind,
                  runtimeProfileId,
                  executablePath,
                ),
              }),
        };
      });
      return [{ runnerId, targets }];
    });
  }, [
    directory,
    host,
    loadRepoRuntimeCatalog,
    reportedProfiles,
    runners,
    runtimeDefinitions,
    workspaces,
  ]);
  const pendingRunnerIds = useSharedValue(
    useMemo(
      () =>
        runners.flatMap(({ runnerId, status }) =>
          status === "online" &&
          (isLoadingRuntimeDefinitions ||
            (directory?.forRunner(runnerId).isLoading &&
              !reported.some((runner) => runner.runnerId === runnerId)))
            ? [runnerId]
            : [],
        ),
      [directory, isLoadingRuntimeDefinitions, reported, runners],
    ),
  );
  const targets = useMemo(
    () =>
      reported.flatMap((runner) =>
        runner.targets.map((target) => ({
          ...target,
          retry: () => retryCatalogRead(client, target.options),
        })),
      ),
    [client, reported],
  );
  const reads = useQueries({
    queries: targets.map(({ options, readiness }) => ({
      ...options,
      enabled: readiness.state === "ready",
    })),
    combine: catalogReads,
  });
  const resources = useMemo(
    () =>
      targets.map(({ options: _options, readiness, retry, ...target }, index) => {
        const { isRefreshing: _isRefreshing, ...resource } = toRuntimeModelCatalogResource({
          query: reads[index] ?? { data: undefined, error: null, isFetching: false },
          readiness,
          isEnabled: true,
          retry,
        });
        return { ...target, ...resource } satisfies RunnerCatalogResource;
      }),
    [reads, targets],
  );
  const runtimes = useMemo(
    () =>
      reported.map(({ runnerId, targets: own }): RunnerRuntimes => ({
        runnerId,
        runtimeKinds: [...new Set(own.map(({ runtimeKind }) => runtimeKind))],
      })),
    [reported],
  );
  // A background refresh mostly gives the same models, and the page then stays still.
  return {
    resources: useSharedValue(resources),
    runtimes: useSharedValue(runtimes),
    pendingRunnerIds,
  };
}

const noRetry = async () => {};

/** The catalogs of the built-in profiles of every runner, as one catalog for each runtime. */
export const combineSharedCatalogs = (
  resources: readonly RunnerCatalogResource[],
  withSharedChoices: (
    runtimeKind: RunnerCatalogResource["runtimeKind"],
    catalog: AgentModelCatalog,
  ) => AgentModelCatalog,
): RuntimeModelCatalogQueryResource[] => {
  const shared = resources.filter((entry) => entry.runtimeProfileId === entry.runtimeKind);
  const runtimeKinds = new Set(shared.map((entry) => entry.runtimeKind));
  return [...runtimeKinds].map((runtimeKind) => {
    const entries = shared.filter((entry) => entry.runtimeKind === runtimeKind);
    const catalogs = entries.flatMap(({ catalog }) => catalog ?? []);
    const models = new Map(
      catalogs
        .flatMap(catalogEntries)
        .map((entry) => [JSON.stringify([entry.providerId, entry.modelId]), entry]),
    );
    const [first] = catalogs;
    return {
      runtimeKind,
      runtimeProfileId: runtimeKind,
      catalog: first
        ? withSharedChoices(runtimeKind, {
            ...first,
            models: [...models.values()],
            disabledEntries: [],
            defaultModelsByProvider: Object.assign(
              {},
              ...catalogs.map((catalog) => catalog.defaultModelsByProvider),
            ),
          })
        : null,
      isLoading: !first && entries.some((entry) => entry.isLoading),
      isEnabled: true,
      error: first ? null : (entries.find((entry) => entry.error)?.error ?? null),
      unavailableReason: first
        ? null
        : (entries.find((entry) => entry.unavailableReason)?.unavailableReason ?? null),
      // A loaded catalog offers no retry, and one function keeps equal catalogs equal.
      retry: first
        ? noRetry
        : async () => {
            await Promise.all(entries.filter((entry) => entry.error).map((entry) => entry.retry()));
          },
    };
  });
};
