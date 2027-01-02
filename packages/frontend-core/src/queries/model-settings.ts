import {
  type EffectiveRepoConfig,
  jsonValuesEqual,
  type ModelSettings,
  type ModelSettingsUpdateInput,
  type ModelSettingsUpdateResult,
} from "@openducktor/contracts";
import { disabledModelsFor } from "@openducktor/core";
import {
  type Query,
  type QueryClient,
  queryOptions,
  replaceEqualDeep,
} from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";
import {
  type CatalogOwner,
  readWithModelSettings,
  withInheritedModels,
  withModelChoices,
} from "./model-settings-reads";
import { type CachedRuntimeCatalog, runtimeCatalogQueryKeys } from "./runtime-catalog";
import { SETTINGS_SNAPSHOT_STALE_TIME_MS, workspaceQueryKeys } from "./workspace-keys";

/** The model settings belong to no runner, so they load while every runner is offline. */
export const modelSettingsQueryOptions = () =>
  queryOptions({
    queryKey: workspaceQueryKeys.modelSettings(),
    queryFn: ({ client }): Promise<ModelSettings> =>
      readWithModelSettings(
        client,
        () => connectionHost(client).modelSettingsRead(),
        (_read, current) => current,
      ),
    staleTime: SETTINGS_SNAPSHOT_STALE_TIME_MS,
  });

/**
 * Changes the model settings in a cached answer. The query keeps its age, its invalidation and its
 * error, because the rest of the answer is as old as the read that gave it.
 */
const patchQueryData = <Data>(query: Query, data: Data): void =>
  query.setState({ data: replaceEqualDeep(query.state.data, data) });

/**
 * Shows new model settings in every cached read that carries them, without a new catalog read. A
 * read that already runs puts them in its own answer. A runner that cannot read the choices of the
 * server adds its own list, so its catalogs load again when a model turned on or off.
 */
export const writeModelSettingsToQueries = (
  queryClient: QueryClient,
  settings: ModelSettings,
): void => {
  const previous = queryClient.getQueryData<ModelSettings>(workspaceQueryKeys.modelSettings());
  queryClient.setQueryData<ModelSettings>(workspaceQueryKeys.modelSettings(), settings);
  const hasNewChoices = ({ runnerId, runtimeKind }: CatalogOwner): boolean => {
    if (!previous) return true;
    const [before, after] = [previous, settings].map((entry) =>
      disabledModelsFor(entry, runnerId, runtimeKind),
    );
    return !jsonValuesEqual(before, after);
  };
  const stale = new Set<Query>();
  for (const query of queryClient.getQueryCache().getAll()) {
    const { queryKey } = query;
    const repoConfigRunner = workspaceQueryKeys.repoConfigRunner(queryKey);
    if (repoConfigRunner !== undefined) {
      const config = queryClient.getQueryData<EffectiveRepoConfig>(queryKey);
      if (config) patchQueryData(query, withInheritedModels(config, settings, repoConfigRunner));
      continue;
    }
    const owner = runtimeCatalogQueryKeys.catalogOwner(queryKey);
    const cached = owner && queryClient.getQueryData<CachedRuntimeCatalog>(queryKey);
    if (!owner || !cached) continue;
    const current = withModelChoices(queryClient, cached, settings, owner);
    if (current) patchQueryData(query, current);
    else if (hasNewChoices(owner)) stale.add(query);
  }
  if (stale.size) void queryClient.invalidateQueries({ predicate: (query) => stale.has(query) });
};

/** Sends one edit to the host, and shows the saved settings in every cached read. */
export const saveModelSettings = async (
  queryClient: QueryClient,
  input: ModelSettingsUpdateInput,
): Promise<ModelSettingsUpdateResult> => {
  const { queryKey } = modelSettingsQueryOptions();
  const baseline = queryClient.getQueryData(queryKey);
  const result = await connectionHost(queryClient).modelSettingsUpdate(input);
  // A change event that arrived first can already hold a later edit of another client.
  if (result.status === "saved" && queryClient.getQueryData(queryKey) === baseline)
    writeModelSettingsToQueries(queryClient, result.settings);
  return result;
};
