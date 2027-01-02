import {
  type AgentModelCatalog,
  type EffectiveRepoConfig,
  type ModelSettings,
  RUNNER_MODEL_CHOICES_CAPABILITY,
  type RunnerId,
  type RunnersListResult,
  type RuntimeKind,
} from "@openducktor/contracts";
import {
  catalogWithAvailability,
  disabledModelsFor,
  inheritedModelDefaults,
} from "@openducktor/core";
import type { QueryClient } from "@tanstack/react-query";
import type { CachedRuntimeCatalog } from "./runtime-catalog";
import { runnerQueryKeys } from "./runner-keys";
import { workspaceQueryKeys } from "./workspace-keys";

/** The runner and the runtime of a model catalog. */
export type CatalogOwner = { runnerId: string; runtimeKind: RuntimeKind };

const savedSettings = (client: QueryClient) =>
  client.getQueryData<ModelSettings>(workspaceQueryKeys.modelSettings());

/**
 * Runs a read whose answer carries model settings. The settings can change while it runs, and the
 * answer then holds the previous ones, so `apply` puts the current ones in it. Without a way to do
 * that, `apply` returns null and the read runs again.
 */
export const readWithModelSettings = async <Value>(
  client: QueryClient,
  read: () => Promise<Value>,
  apply: (value: Value, settings: ModelSettings) => Value | null,
): Promise<Value> => {
  for (;;) {
    const before = savedSettings(client);
    // react-doctor-disable-next-line react-doctor/async-await-in-loop
    const value = await read();
    const settings = savedSettings(client);
    if (!settings || settings === before) return value;
    const current = apply(value, settings);
    if (current !== null) return current;
  }
};

export const withInheritedModels = (
  config: EffectiveRepoConfig,
  settings: ModelSettings,
  runnerId: RunnerId | null,
): EffectiveRepoConfig => ({
  ...config,
  inheritedModels: inheritedModelDefaults(settings, runnerId),
});

/** False for a runner that adds its own list to the choices, so only a new read shows a change. */
const runnerReadsChoices = (client: QueryClient, runnerId: string): boolean =>
  client
    .getQueryData<RunnersListResult>(runnerQueryKeys.list)
    ?.runners.find((runner) => runner.runnerId === runnerId)
    ?.capabilities.includes(RUNNER_MODEL_CHOICES_CAPABILITY) ?? false;

/** The catalog with the current choices, or null when only a new read can show them. */
export const withModelChoices = (
  client: QueryClient,
  cached: CachedRuntimeCatalog,
  settings: ModelSettings,
  { runnerId, runtimeKind }: CatalogOwner,
): CachedRuntimeCatalog | null => {
  if (!runnerReadsChoices(client, runnerId)) return null;
  const disabled = disabledModelsFor(settings, runnerId, runtimeKind);
  const apply = (catalog: AgentModelCatalog) => catalogWithAvailability(catalog, disabled);
  const { models } = cached;
  if (models?.status === "available")
    return { ...cached, models: { ...models, catalog: apply(models.catalog) } };
  if (models?.lastCatalog)
    return { ...cached, models: { ...models, lastCatalog: apply(models.lastCatalog) } };
  return cached;
};
