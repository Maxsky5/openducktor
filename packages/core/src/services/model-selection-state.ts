import { isCatalogModelDisabled } from "./model-availability";
import {
  resolveRuntimeProfileId,
  type AgentModelFavorite,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import type { AgentModelCatalog, AgentModelSelection } from "../types/agent-orchestrator";
import {
  findCatalogModel,
  findMatchingCatalogSpeed,
  normalizeCatalogSpeed,
  normalizeCatalogVariant,
  normalizeVisibleCatalogProfileId,
  pickCatalogDefaultModel,
  pickVisibleCatalogDefaultProfileId,
  resolveSavedModelAlias,
  selectionSpeedPreference,
  type SpeedPreference,
} from "./model-catalog-selection";

export type ResolvedModelPair = {
  selection: AgentModelSelection;
  model: AgentModelCatalog["models"][number];
};

export const pickDefaultVisibleSelectionForCatalog = (
  catalog: AgentModelCatalog | null,
  runtimeProfileId?: RuntimeProfileId | null,
): AgentModelSelection | null => {
  if (!catalog) {
    return null;
  }

  const defaultModel = pickCatalogDefaultModel(catalog);
  if (!defaultModel) {
    return null;
  }
  const profileId = pickVisibleCatalogDefaultProfileId(catalog);
  const variant = normalizeCatalogVariant(defaultModel, undefined);
  const runtimeKind = catalog.runtime?.kind;
  if (!runtimeKind) {
    return null;
  }

  const selection: AgentModelSelection = {
    runtimeKind,
    providerId: defaultModel.providerId,
    modelId: defaultModel.modelId,
  };
  if (runtimeProfileId) {
    selection.runtimeProfileId = runtimeProfileId;
  }
  if (variant) {
    selection.variant = variant;
  }
  if (profileId) {
    selection.profileId = profileId;
  }
  return selection;
};

export const coerceVisibleSelectionToCatalog = (
  catalog: AgentModelCatalog | null,
  selection: AgentModelSelection | null,
): AgentModelSelection | null => {
  if (!catalog || !selection) {
    return selection;
  }
  if (
    catalog.runtime?.kind &&
    selection.runtimeKind &&
    catalog.runtime.kind !== selection.runtimeKind
  ) {
    return null;
  }

  const model = findCatalogModel(catalog, resolveSavedModelAlias(catalog, selection));
  if (!model) {
    return null;
  }

  const variant = normalizeCatalogVariant(model, selection.variant);
  const profileId = normalizeVisibleCatalogProfileId(catalog, selection.profileId);
  const runtimeKind = selection.runtimeKind ?? catalog.runtime?.kind;
  if (!runtimeKind) {
    return null;
  }

  const normalizedSelection: AgentModelSelection = {
    runtimeKind,
    providerId: model.providerId,
    modelId: model.modelId,
  };
  if (selection.runtimeProfileId) {
    normalizedSelection.runtimeProfileId = selection.runtimeProfileId;
  }
  if (variant) {
    normalizedSelection.variant = variant;
  }
  if (profileId) {
    normalizedSelection.profileId = profileId;
  }
  const speed = normalizeCatalogSpeed(model, selection.speed);
  if (speed) {
    normalizedSelection.speed = speed;
  }
  return normalizedSelection;
};

export const isSameSelection = (
  a: AgentModelSelection | null | undefined,
  b: AgentModelSelection | null | undefined,
): boolean => {
  if (!a && !b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  // OpenCode treats an omitted variant and "default" as the same native model settings.
  const defaultVariant = a.runtimeKind === "opencode" ? "default" : "";
  const aProfile = a.runtimeKind
    ? resolveRuntimeProfileId(a.runtimeKind, a.runtimeProfileId)
    : (a.runtimeProfileId ?? "");
  const bProfile = b.runtimeKind
    ? resolveRuntimeProfileId(b.runtimeKind, b.runtimeProfileId)
    : (b.runtimeProfileId ?? "");
  return (
    a.providerId === b.providerId &&
    a.modelId === b.modelId &&
    a.runtimeKind === b.runtimeKind &&
    aProfile === bProfile &&
    (a.variant ?? defaultVariant) === (b.variant ?? defaultVariant) &&
    (a.profileId ?? "") === (b.profileId ?? "") &&
    a.speed === b.speed
  );
};

export const resolvePreferredModelSelection = ({
  catalog,
  preferredSelection,
  fallbackSelection,
}: {
  catalog: AgentModelCatalog | null;
  preferredSelection: AgentModelSelection | null;
  fallbackSelection: AgentModelSelection | null;
}): AgentModelSelection | null => {
  if (catalog && preferredSelection && isCatalogModelDisabled(catalog, preferredSelection))
    return null;
  const normalizedPreferred = coerceVisibleSelectionToCatalog(catalog, preferredSelection);
  if (normalizedPreferred) {
    return normalizedPreferred;
  }
  if (fallbackSelection) {
    return coerceVisibleSelectionToCatalog(catalog, fallbackSelection);
  }
  return pickDefaultVisibleSelectionForCatalog(catalog);
};

export const resolveInitialModelSelection = ({
  catalog,
  defaultSelection,
  runtimeKind,
  runtimeProfileId,
  selectedModel,
}: {
  catalog: AgentModelCatalog | null;
  defaultSelection: AgentModelSelection | null;
  runtimeKind: RuntimeKind | null;
  runtimeProfileId?: RuntimeProfileId | null | undefined;
  selectedModel: AgentModelSelection | null;
}): AgentModelSelection | null => {
  if (!runtimeKind) {
    return null;
  }

  const targetProfileId = resolveRuntimeProfileId(runtimeKind, runtimeProfileId);
  const matchesTargetProfile = (selection: AgentModelSelection | null): boolean => {
    if (!selection) return false;
    if (selection.runtimeKind && selection.runtimeKind !== runtimeKind) return false;
    return resolveRuntimeProfileId(runtimeKind, selection.runtimeProfileId) === targetProfileId;
  };
  const withProfile = (selection: AgentModelSelection): AgentModelSelection => {
    const next: AgentModelSelection = { ...selection, runtimeKind };
    if (runtimeProfileId) {
      next.runtimeProfileId = runtimeProfileId;
    }
    return next;
  };

  const runtimeCatalog = catalog?.runtime?.kind === runtimeKind ? catalog : null;
  const requestedSelection =
    selectedModel && matchesTargetProfile(selectedModel) ? withProfile(selectedModel) : null;
  const runtimeDefault =
    defaultSelection && matchesTargetProfile(defaultSelection)
      ? withProfile(defaultSelection)
      : null;
  if (
    runtimeCatalog &&
    requestedSelection &&
    isCatalogModelDisabled(runtimeCatalog, requestedSelection)
  )
    return null;
  const normalizedRequested = runtimeCatalog
    ? coerceVisibleSelectionToCatalog(runtimeCatalog, requestedSelection)
    : requestedSelection;
  const normalizedDefault = runtimeCatalog
    ? coerceVisibleSelectionToCatalog(runtimeCatalog, runtimeDefault)
    : runtimeDefault;

  const selected = normalizedRequested ?? normalizedDefault;
  if (selected) {
    return selected;
  }
  if (runtimeDefault) {
    return null;
  }
  return pickDefaultVisibleSelectionForCatalog(runtimeCatalog, runtimeProfileId);
};

export const resolveModelSelectionForRuntimeChange = ({
  catalog,
  currentSelection,
  defaultSelection,
  selectedModel,
  runtimeKind,
  runtimeProfileId,
}: {
  catalog: AgentModelCatalog | null;
  currentSelection: AgentModelSelection | null;
  defaultSelection: AgentModelSelection | null;
  selectedModel: AgentModelSelection | null;
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | null | undefined;
}): AgentModelSelection | null => {
  const targetProfileId = resolveRuntimeProfileId(runtimeKind, runtimeProfileId);
  const currentProfileId = currentSelection?.runtimeKind
    ? resolveRuntimeProfileId(currentSelection.runtimeKind, currentSelection.runtimeProfileId)
    : null;
  if (currentSelection?.runtimeKind === runtimeKind && currentProfileId === targetProfileId) {
    return currentSelection;
  }

  return resolveInitialModelSelection({
    catalog,
    defaultSelection,
    runtimeKind,
    runtimeProfileId,
    selectedModel,
  });
};

export const resolveModelSelectionForPair = ({
  catalog,
  currentCatalog,
  currentSelection,
  defaultSelection,
  selectedModel,
  value,
}: {
  catalog: AgentModelCatalog | null;
  /** The catalog of `currentSelection`. It gives the speed label to match in another runtime. */
  currentCatalog: AgentModelCatalog | null;
  currentSelection: AgentModelSelection | null;
  defaultSelection: AgentModelSelection | null;
  selectedModel: AgentModelSelection | null;
  value: AgentModelFavorite & { variant?: string | undefined };
}): ResolvedModelPair | null => {
  if (!catalog || (catalog.runtime?.kind && catalog.runtime.kind !== value.runtimeKind)) {
    return null;
  }

  const model = findCatalogModel(catalog, value);
  if (!model) {
    return null;
  }

  const runtimeSelection = resolveModelSelectionForRuntimeChange({
    catalog,
    currentSelection,
    defaultSelection,
    selectedModel,
    runtimeKind: value.runtimeKind,
    runtimeProfileId: value.runtimeProfileId,
  });
  const selection = resolveModelSelectionForModelChange({
    catalog,
    currentSelection: runtimeSelection,
    modelKey: `${model.providerId}/${model.modelId}`,
    runtimeKind: value.runtimeKind,
    runtimeProfileId: value.runtimeProfileId,
    preferredVariant: value.variant ?? currentSelection?.variant,
    preferredSpeed: selectionSpeedPreference(currentCatalog, currentSelection),
  });
  if (
    !selection ||
    selection.runtimeKind !== value.runtimeKind ||
    selection.providerId !== value.providerId ||
    selection.modelId !== value.modelId
  ) {
    return null;
  }

  return { selection, model };
};

export const resolveModelSelectionForProfileChange = ({
  catalog,
  currentSelection,
  profileId,
  runtimeKind,
}: {
  catalog: AgentModelCatalog | null;
  currentSelection: AgentModelSelection | null;
  profileId: string;
  runtimeKind: RuntimeKind;
}): AgentModelSelection | null => {
  if (!currentSelection || currentSelection.runtimeKind !== runtimeKind) {
    return null;
  }

  const normalizedProfileId = catalog
    ? normalizeVisibleCatalogProfileId(catalog, profileId)
    : profileId || undefined;
  if (!normalizedProfileId) {
    return currentSelection;
  }

  return { ...currentSelection, profileId: normalizedProfileId };
};

/**
 * Keeps `preferredVariant` and `preferredSpeed` when the new model supports them.
 * Otherwise the selection uses the first variant of the model and standard speed.
 */
export const resolveModelSelectionForModelChange = ({
  catalog,
  currentSelection,
  modelKey,
  runtimeKind,
  runtimeProfileId,
  preferredVariant,
  preferredSpeed,
}: {
  catalog: AgentModelCatalog | null;
  currentSelection: AgentModelSelection | null;
  modelKey: string;
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
  preferredVariant: string | undefined;
  preferredSpeed: SpeedPreference | undefined;
}): AgentModelSelection | null => {
  if (!catalog || (catalog.runtime?.kind && catalog.runtime.kind !== runtimeKind)) {
    return currentSelection;
  }

  const model = catalog.models.find(
    (entry) => entry.id === modelKey || `${entry.providerId}/${entry.modelId}` === modelKey,
  );
  if (!model) {
    return currentSelection;
  }

  const variant = normalizeCatalogVariant(model, preferredVariant);
  const profileId = normalizeVisibleCatalogProfileId(
    catalog,
    currentSelection?.profileId ?? pickVisibleCatalogDefaultProfileId(catalog),
  );
  const resolvedProfileId =
    runtimeProfileId ??
    (currentSelection?.runtimeKind === runtimeKind ? currentSelection.runtimeProfileId : undefined);
  const selection: AgentModelSelection = {
    runtimeKind,
    providerId: model.providerId,
    modelId: model.modelId,
  };
  if (resolvedProfileId) {
    selection.runtimeProfileId = resolvedProfileId;
  }
  if (variant) {
    selection.variant = variant;
  }
  if (profileId) {
    selection.profileId = profileId;
  }
  const speed = findMatchingCatalogSpeed(model, preferredSpeed)?.id;
  if (speed) {
    selection.speed = speed;
  }
  return selection;
};

export const resolveModelSelectionForVariantChange = ({
  catalog,
  currentSelection,
  variant,
}: {
  catalog: AgentModelCatalog | null;
  currentSelection: AgentModelSelection | null;
  variant: string;
}): AgentModelSelection | null => {
  if (!currentSelection) {
    return null;
  }
  if (!catalog) {
    return { ...currentSelection, variant };
  }

  const model = findCatalogModel(catalog, currentSelection);
  if (!model) {
    return currentSelection;
  }
  const normalizedVariant = normalizeCatalogVariant(model, variant);
  const { variant: _currentVariant, ...selectionWithoutVariant } = currentSelection;
  const nextSelection: AgentModelSelection = { ...selectionWithoutVariant };
  if (normalizedVariant) {
    nextSelection.variant = normalizedVariant;
  }
  return nextSelection;
};
