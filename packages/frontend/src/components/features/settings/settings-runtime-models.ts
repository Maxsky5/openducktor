import type {
  AgentModelDescriptor,
  DisabledProviderModels,
  RuntimeProfileSettings,
  SettingsSnapshot,
  WorkspaceRecord,
} from "@openducktor/contracts";
import {
  findRuntimeCatalogResource,
  type RuntimeModelCatalogQueryResource,
} from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import { useMemo } from "react";
import { findDefaultsUsingProfile } from "./settings-runtime-profiles-model";

export type ProfileModelSelection = {
  resources: readonly RuntimeModelCatalogQueryResource[];
  hasCheckout: boolean;
  snapshot: Pick<SettingsSnapshot, "workspaces"> & { notice?: string | null };
  workspaces: readonly WorkspaceRecord[];
};

export type ProviderGroup = {
  providerId: string;
  provider: string;
  models: AgentModelDescriptor[];
  excluded: ReadonlySet<string>;
  duplicateNames: ReadonlySet<string>;
  enabled: number;
};

function groupModels(
  catalog: RuntimeModelCatalogQueryResource["catalog"] | undefined,
  disabledModels: RuntimeProfileSettings["disabledModels"],
): ProviderGroup[] {
  if (!catalog) return [];
  const providers = new Map<string, AgentModelDescriptor[]>();
  for (const model of [...catalog.models, ...(catalog.disabledEntries ?? [])]) {
    const group = providers.get(model.providerId);
    if (group) group.push(model);
    else providers.set(model.providerId, [model]);
  }
  const exclusions = new Map(disabledModels?.map((row) => [row.providerId, row.modelIds]));
  const groups: ProviderGroup[] = [];
  for (const [providerId, models] of providers) {
    const ids = new Set<string>();
    const names = new Set<string>();
    const duplicateNames = new Set<string>();
    for (const { modelName, modelId } of models) {
      if (ids.has(modelId)) return [];
      ids.add(modelId);
      if (names.has(modelName)) duplicateNames.add(modelName);
      names.add(modelName);
    }
    const { providerName } = models[0]!;
    const provider =
      providerName.toLowerCase().replaceAll(" ", "-") === providerId.toLowerCase()
        ? providerName
        : `${providerName} (${providerId})`;
    const excluded = new Set(exclusions.get(providerId));
    const enabled = models.filter((model) => !excluded.has(model.modelId)).length;
    groups.push({ providerId, provider, models, excluded, enabled, duplicateNames });
  }
  return groups;
}

export function updateExclusions(
  rows: RuntimeProfileSettings["disabledModels"],
  groups: ProviderGroup[],
  enabled: boolean,
  provider?: ProviderGroup,
  modelId?: string,
): DisabledProviderModels[] | undefined {
  if (!provider && enabled) return undefined;
  const updated = new Map(rows?.map((row) => [row.providerId, row]));
  for (const group of provider ? [provider] : groups) {
    const { providerId, models } = group;
    const excluded = new Set(updated.get(providerId)?.modelIds);
    if (modelId) {
      if (enabled) excluded.delete(modelId);
      else excluded.add(modelId);
    } else if (enabled) excluded.clear();
    else for (const model of models) excluded.add(model.modelId);
    if (excluded.size) updated.set(providerId, { providerId, modelIds: [...excluded].sort() });
    else updated.delete(providerId);
  }
  return updated.size
    ? [...updated.values()].sort((a, b) => a.providerId.localeCompare(b.providerId))
    : undefined;
}

function catalogNotice(
  profile: RuntimeProfileSettings,
  checkout: boolean,
  resource: RuntimeModelCatalogQueryResource | undefined,
  providers: ProviderGroup[],
): { message: string; reload?: () => Promise<void> } | null {
  if (!checkout)
    return { message: "Open a workspace with a checkout on this runner to load models." };
  if (!profile.enabled)
    return { message: "Enable this profile and save your settings to load its models." };
  if (!resource?.isEnabled) return { message: "Save this profile to load its models." };
  if (resource.isLoading) return { message: "Loading models…" };
  if (resource.unavailableReason) return { message: resource.unavailableReason };
  if (resource.error || !resource.catalog) {
    return {
      message:
        "Could not load the full catalog. Check the profile and reload its models. Saved choices stay in effect.",
      reload: resource.retry,
    };
  }
  if (!providers.length) {
    return {
      message: "This model list is incomplete. Check your provider settings and reload the models.",
      reload: resource.retry,
    };
  }
  return null;
}

export type ModelFilters = {
  search: string;
  status: "all" | "enabled" | "disabled";
  providerId: string;
};

export const DEFAULT_MODEL_FILTERS: ModelFilters = { search: "", status: "all", providerId: "" };

export function filterModels(
  groups: ProviderGroup[],
  { search, providerId, status }: ModelFilters,
) {
  const terms = search.trim().toLowerCase().split(/\s+/);
  return groups.flatMap((group) => {
    if (providerId && providerId !== group.providerId) return [];
    const provider = `${group.provider} ${group.providerId}`.toLowerCase();
    const modelTerms = terms.filter((term) => !provider.includes(term));
    const visible =
      !modelTerms.length && status === "all"
        ? group.models
        : group.models.filter(({ modelId, modelName }) => {
            if (status === "enabled" && group.excluded.has(modelId)) return false;
            if (status === "disabled" && !group.excluded.has(modelId)) return false;
            if (!modelTerms.length) return true;
            const text = `${modelName} ${modelId}`.toLowerCase();
            return modelTerms.every((term) => text.includes(term));
          });
    return visible.length ? [{ group, visible }] : [];
  });
}

export function useProfileModels(
  profile: RuntimeProfileSettings,
  selection: ProfileModelSelection,
) {
  const resource = findRuntimeCatalogResource(selection.resources, profile.runtimeKind, profile.id);
  const catalog = resource?.catalog;
  const providers = useMemo(
    () => groupModels(catalog, profile.disabledModels),
    [catalog, profile.disabledModels],
  );
  const notice = catalogNotice(profile, selection.hasCheckout, resource, providers);
  const total = providers.reduce((count, group) => count + group.models.length, 0);
  const enabled = providers.reduce((count, group) => count + group.enabled, 0);
  const defaults = profile.disabledModels?.length
    ? findDefaultsUsingProfile(
        selection.snapshot,
        selection.workspaces,
        profile.id,
        profile.disabledModels,
        catalog,
      )
    : [];
  const excludedCount =
    profile.disabledModels?.reduce((sum, group) => sum + group.modelIds.length, 0) ?? 0;
  return {
    profileName: profile.name,
    providers,
    total,
    enabled,
    excludedCount,
    defaults,
    loading: resource?.isLoading === true,
    issue: notice?.message,
    reload: notice?.reload,
  };
}
