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

/** The excluded models of a catalog, with and without a catalog entry. */
export const catalogDisabledModels = (catalog: AgentModelCatalog): DisabledProviderModels[] =>
  mergeDisabledModels(
    (catalog.disabledEntries ?? []).map(({ providerId, modelId }) => ({
      providerId,
      modelIds: [modelId],
    })),
    catalog.unlistedDisabledModels ?? [],
  );

export const mergeDisabledModels = (
  ...lists: (readonly DisabledProviderModels[])[]
): DisabledProviderModels[] => {
  const providers = new Map<string, Set<string>>();
  for (const { providerId, modelIds } of lists.flat()) {
    const merged = providers.get(providerId) ?? new Set();
    for (const modelId of modelIds) merged.add(modelId);
    providers.set(providerId, merged);
  }
  return [...providers].map(([providerId, modelIds]) => ({ providerId, modelIds: [...modelIds] }));
};

/** Every model of a catalog, on or off, in the order of the runtime. */
export const catalogEntries = (catalog: AgentModelCatalog): AgentModelDescriptor[] => {
  const entries = [...catalog.models];
  const last = Number.MAX_SAFE_INTEGER;
  // The lowest position first, so each model finds the ones before it in place.
  const disabled = (catalog.disabledEntries ?? []).toSorted(
    (a, b) => (a.position ?? last) - (b.position ?? last),
  );
  for (const { position = last, ...entry } of disabled) entries.splice(position, 0, entry);
  return entries;
};

/** Splits the entries of a catalog into enabled and disabled models. It replaces an earlier split. */
export function catalogWithAvailability(
  catalog: AgentModelCatalog,
  disabled: readonly DisabledProviderModels[],
): AgentModelCatalog {
  const { disabledEntries: previous = [], unlistedDisabledModels: _unlisted, ...rest } = catalog;
  if (!disabled.length && !previous.length) return rest;
  const excluded = new Map(
    disabled.map(({ providerId, modelIds }) => [providerId, new Set(modelIds)]),
  );
  const models: AgentModelDescriptor[] = [];
  const disabledEntries: NonNullable<AgentModelCatalog["disabledEntries"]> = [];
  for (const [position, entry] of catalogEntries(catalog).entries()) {
    if (excluded.get(entry.providerId)?.has(entry.modelId))
      disabledEntries.push({ ...entry, position });
    else models.push(entry);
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
    ...rest,
    models,
    disabledEntries,
    ...(unlistedDisabledModels.length && { unlistedDisabledModels }),
    defaultModelsByProvider,
  };
}

export const withModelAvailability = (
  native: AgentRuntimeCatalog,
  disabled: readonly DisabledProviderModels[],
): AgentRuntimeCatalog =>
  native.models?.status === "available"
    ? {
        ...native,
        models: {
          status: "available",
          catalog: catalogWithAvailability(native.models.catalog, disabled),
        },
      }
    : native;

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
) {
  if (!catalog?.disabledEntries?.length && !catalog?.unlistedDisabledModels?.length) return null;
  if (!catalog.models.length)
    return `No ${catalog.runtime ? `${catalog.runtime.label} ` : ""}models are on. Turn on a model in Settings > Models.`;
  if (!choice || !isCatalogModelDisabled(catalog, choice)) return null;
  return disabledModelMessage(choice, excludedCatalogModel(catalog, choice));
}

/** Names the model as the pickers do. A model without a catalog entry shows its IDs. */
export const disabledModelMessage = (choice: ModelId, entry?: AgentModelDescriptor) =>
  `“${entry?.modelName ?? choice.modelId}” from “${entry?.providerName ?? choice.providerId}” is off. Turn it on in Settings > Models or choose a different model.`;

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
  const disabled = disabledSelectionMessage(catalog, selection);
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
