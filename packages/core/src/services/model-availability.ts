import {
  type AgentModelCatalog,
  type AgentModelDescriptor,
  type AgentRuntimeCatalog,
  type DisabledProviderModels,
  type ModelTarget,
  type RuntimeProfileSettings,
  resolveRuntimeProfileId,
  type AgentTranscriptModelSelection as AgentModelSelection,
  type SubagentStartInput,
} from "@openducktor/contracts";

type ModelId = Pick<ModelTarget, "providerId" | "modelId">;

export const isModelDisabled = (
  disabled: readonly DisabledProviderModels[],
  selection: ModelId,
): boolean =>
  disabled.some(
    ({ providerId, modelIds }) =>
      providerId === selection.providerId && modelIds.includes(selection.modelId),
  );

export function withModelAvailability(
  native: AgentRuntimeCatalog,
  disabled: readonly DisabledProviderModels[],
  profileName?: string,
): AgentRuntimeCatalog {
  if (!disabled.length || native.models?.status !== "available") return native;
  const catalog = native.models.catalog;
  const excluded = new Map(
    disabled.map(({ providerId, modelIds }) => [providerId, new Set(modelIds)]),
  );
  const models: AgentModelDescriptor[] = [];
  const disabledEntries: AgentModelDescriptor[] = [];
  for (const entry of catalog.models) {
    const target = excluded.get(entry.providerId)?.has(entry.modelId) ? disabledEntries : models;
    target.push(entry);
  }
  for (const entry of disabledEntries) excluded.get(entry.providerId)?.delete(entry.modelId);
  const unlistedDisabledModels: DisabledProviderModels[] = [];
  for (const [providerId, ids] of excluded) {
    if (ids.size) unlistedDisabledModels.push({ providerId, modelIds: [...ids] });
  }
  const defaultModelsByProvider = Object.fromEntries(
    Object.entries(catalog.defaultModelsByProvider).filter(([provider, id]) =>
      models.some((entry) => entry.providerId === provider && entry.modelId === id),
    ),
  );
  return {
    ...native,
    models: {
      status: "available",
      catalog: {
        ...catalog,
        models,
        disabledEntries,
        ...(unlistedDisabledModels.length && { unlistedDisabledModels }),
        defaultModelsByProvider,
        ...(profileName && { disabledProfileName: profileName }),
      },
    },
  };
}

function catalogExclusion(catalog: AgentModelCatalog, choice: ModelId) {
  if (isModelDisabled(catalog.unlistedDisabledModels ?? [], choice)) return "unlisted";
  if (!catalog.disabledEntries?.length) return;
  const exact = (entry: AgentModelDescriptor) =>
    entry.providerId === choice.providerId && entry.modelId === choice.modelId;
  if (catalog.models.some(exact)) return;
  return (
    catalog.disabledEntries.find(exact) ??
    catalog.disabledEntries.find(
      (entry) => entry.providerId === choice.providerId && entry.aliases?.includes(choice.modelId),
    )
  );
}

export function excludedCatalogModel(catalog: AgentModelCatalog, choice: ModelId) {
  const excluded = catalogExclusion(catalog, choice);
  return excluded === "unlisted" ? undefined : excluded;
}

export const isCatalogModelDisabled = (catalog: AgentModelCatalog, choice: ModelId) =>
  catalogExclusion(catalog, choice) !== undefined;

export function disabledSelectionMessage(
  catalog: AgentModelCatalog | null | undefined,
  choice?: ModelId | null,
  profileName?: string,
) {
  if (!catalog?.disabledEntries?.length && !catalog?.unlistedDisabledModels?.length) return null;
  const profile = profileName ?? catalog.disabledProfileName ?? catalog.runtime?.label;
  if (!catalog.models.length)
    return `No models are enabled${profile ? " in profile “" + profile + "”" : ""}. Enable a model in Settings > Agent runtimes.`;
  return choice && isCatalogModelDisabled(catalog, choice)
    ? disabledModelMessage(profile ?? "Default", choice)
    : null;
}

export const disabledModelMessage = (profile: string, choice: ModelId) =>
  `“${choice.modelId}” from “${choice.providerId}” is disabled in profile “${profile}”. Enable it in Settings > Agent runtimes or choose a different model.`;

function runtimeSelection({ effort, ...model }: SubagentStartInput["model"]): AgentModelSelection {
  return { ...model, ...(effort !== null && { variant: effort }) };
}

/** Resolve only the omitted harness and runtime profile. A native agent preset is never inherited. */
export function subagentModelSelection(
  parent: Pick<ModelTarget, "runtimeKind" | "runtimeProfileId">,
  input: SubagentStartInput["model"] | AgentModelSelection,
) {
  const model = "effort" in input ? runtimeSelection(input) : input;
  const runtimeKind = model.runtimeKind ?? parent.runtimeKind;
  const inherited = runtimeKind === parent.runtimeKind ? parent.runtimeProfileId : undefined;
  return {
    ...model,
    runtimeKind,
    runtimeProfileId: resolveRuntimeProfileId(runtimeKind, model.runtimeProfileId ?? inherited),
  };
}

export function exactModelProblem(
  profile: Pick<RuntimeProfileSettings, "name">,
  catalog: AgentModelCatalog,
  selection: AgentModelSelection,
): string | null {
  const disabled = disabledSelectionMessage(catalog, selection, profile.name);
  if (disabled) return disabled;
  const matches = catalog.models.filter(
    (entry) => entry.providerId === selection.providerId && entry.modelId === selection.modelId,
  );
  const [entry] = matches;
  if (!entry || matches.length !== 1)
    return `The model is ${entry ? "ambiguous" : "unavailable"} in profile “${profile.name}”. Select an exact enabled provider and model ID.`;
  if (selection.variant !== undefined && !entry.variants.includes(selection.variant))
    return `This model does not support the requested effort. ${entry.variants.length ? `Set model.effort to one of: ${entry.variants.join(", ")}.` : "Set model.effort to null."}`;
  if (
    selection.speed !== undefined &&
    (catalog.speedAvailability?.status === "blocked" ||
      !entry.speedLevels?.some((level) => level.id === selection.speed))
  )
    return "This model cannot use the requested speed. Remove the speed or choose a supported one.";
  return null;
}

/** A subagent never starts with the hidden default effort of its runtime. The launch names one. */
export function missingEffortProblem(
  catalog: AgentModelCatalog,
  selection: AgentModelSelection,
): string | null {
  if (selection.variant !== undefined) return null;
  const entry = catalog.models.find(
    ({ providerId, modelId }) =>
      providerId === selection.providerId && modelId === selection.modelId,
  );
  if (!entry?.variants.length) return null;
  return `Choose an effort for “${entry.modelId}”. Set model.effort to one of: ${entry.variants.join(", ")}. Then start the subagent again.`;
}
