import {
  type AgentModelFavorite,
  modelProfileKey,
  type ModelProfileRef,
  defaultRuntimeProfileId,
  resolveRuntimeProfileId,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import {
  type AgentModelCatalog,
  type AgentModelSelection,
  findCatalogModel,
  resolveSavedModelAlias,
} from "@openducktor/core";

import {
  formatHarnessAndProfileName,
  formatRuntimeProfileLabel,
  sortRuntimeProfiles,
  type RuntimeProfileDescriptorLike,
} from "../../lib/runtime-profile-labels";
import type {
  RuntimeCatalogProfileTarget,
  RuntimeModelCatalogQueryResource,
  RuntimeModelCatalogResource,
} from "../../queries/use-runtime-model-catalogs";

export type ModelPickerValue = ModelProfileRef & { variant?: string | undefined };
export type ModelPickerView = "favorites" | RuntimeProfileId;

export type ModelPickerCatalogResource =
  | {
      status: "loading";
      catalog: null;
      retry: () => Promise<void>;
    }
  | {
      status: "ready";
      catalog: AgentModelCatalog;
    }
  | {
      status: "failed";
      catalog: AgentModelCatalog | null;
      error: string;
      retry: () => Promise<void>;
    }
  | {
      status: "unavailable";
      catalog: null;
      reason: string;
    };

/** A failed refresh keeps its last catalog selectable. */
export const selectableModelPickerCatalog = (
  resource: ModelPickerCatalogResource | undefined,
): AgentModelCatalog | null =>
  resource?.status === "ready" || resource?.status === "failed" ? resource.catalog : null;

type ModelPickerCatalogResourceInput = {
  catalog: AgentModelCatalog | null;
  /** No catalog is shown yet, and a read runs or waits for the runtime. */
  isLoading: boolean;
  error: string | null;
  isAvailable: boolean;
  unavailableReason: string;
  retry?: () => Promise<void>;
};

const requiredRetry = (retry: (() => Promise<void>) | undefined): (() => Promise<void>) => {
  if (!retry) {
    throw new Error("A loading or failed model catalog must provide a retry action.");
  }
  return retry;
};

export const unavailableModelPickerCatalogResource = (
  reason: string,
): ModelPickerCatalogResource => ({
  status: "unavailable",
  catalog: null,
  reason,
});

/** A cached catalog stays ready during a background refresh. `isLoading` covers only a first read. */
export const toModelPickerCatalogResource = ({
  catalog,
  isLoading,
  error,
  isAvailable,
  unavailableReason,
  retry,
}: ModelPickerCatalogResourceInput): ModelPickerCatalogResource => {
  if (!isAvailable) {
    return unavailableModelPickerCatalogResource(unavailableReason);
  }
  if (isLoading && !catalog) {
    return { status: "loading", catalog: null, retry: requiredRetry(retry) };
  }
  if (error) {
    return { status: "failed", catalog, error, retry: requiredRetry(retry) };
  }
  if (!catalog) {
    return unavailableModelPickerCatalogResource(unavailableReason);
  }
  return { status: "ready", catalog };
};

/** A runtime that cannot serve its catalog shows its own reason, such as a failed start. */
export const modelPickerResourceFromCatalogQuery = (
  resource: RuntimeModelCatalogResource | undefined,
  unavailableReason = "This runtime catalog is not available yet.",
): ModelPickerCatalogResource =>
  resource
    ? toModelPickerCatalogResource({
        catalog: resource.catalog,
        isLoading: resource.isLoading,
        error: resource.error,
        isAvailable: resource.isEnabled,
        unavailableReason: resource.unavailableReason ?? unavailableReason,
        retry: resource.retry,
      })
    : unavailableModelPickerCatalogResource(unavailableReason);

export type ModelPickerRuntime = {
  descriptor: RuntimeDescriptor;
  runtimeProfileId?: RuntimeProfileId | undefined;
  /** Profile display name shown alongside the harness label when the harness has 2+ profiles. */
  profileLabel?: string | undefined;
  resource: ModelPickerCatalogResource;
  isEnabledForFavorites: boolean;
  disabledReason?: string | null;
};

export const modelPickerRuntimeProfileId = (
  runtime: Pick<ModelPickerRuntime, "descriptor" | "runtimeProfileId">,
): RuntimeProfileId => runtime.runtimeProfileId ?? defaultRuntimeProfileId(runtime.descriptor.kind);

/** Orders model picker runtimes by harness order, with each harness's default profile first. */
export const sortModelPickerRuntimes = (
  runtimes: readonly ModelPickerRuntime[],
  kindOrder: readonly RuntimeKind[],
): ModelPickerRuntime[] => {
  const ordered = sortRuntimeProfiles(
    runtimes.map((runtime, index) => ({
      index,
      id: modelPickerRuntimeProfileId(runtime),
      runtimeKind: runtime.descriptor.kind,
      name: runtime.profileLabel ?? runtime.descriptor.label,
    })),
    kindOrder,
  );
  return ordered.map((entry) => runtimes[entry.index]!);
};

/** Resolves the selectable catalog matching a picked model value across `runtimes`. */
export const findSelectableCatalogForPickerValue = (
  runtimes: readonly ModelPickerRuntime[],
  value: Pick<ModelPickerValue, "runtimeKind" | "runtimeProfileId">,
): AgentModelCatalog | null => {
  const targetProfileId = resolveRuntimeProfileId(value.runtimeKind, value.runtimeProfileId);
  const runtime = runtimes.find(
    (candidate) => modelPickerRuntimeProfileId(candidate) === targetProfileId,
  );
  return selectableModelPickerCatalog(runtime?.resource);
};

/** Builds one `ModelPickerRuntime` with consistent profile label formatting. */
export const buildModelPickerRuntimeEntry = ({
  descriptor,
  runtimeProfileId,
  profiles,
  isEnabledForFavorites,
  resource,
  omitDefaultProfileId = false,
}: {
  descriptor: RuntimeDescriptor;
  runtimeProfileId?: RuntimeProfileId | null | undefined;
  profiles?: readonly RuntimeProfileDescriptorLike[] | undefined;
  isEnabledForFavorites: boolean;
  resource: ModelPickerCatalogResource;
  omitDefaultProfileId?: boolean | undefined;
}): ModelPickerRuntime => {
  const formatted = formatRuntimeProfileLabel({
    runtimeKind: descriptor.kind,
    runtimeProfileId,
    profiles,
    descriptorLabel: descriptor.label,
  });
  const entry: ModelPickerRuntime = {
    descriptor,
    isEnabledForFavorites,
    resource,
  };
  if (runtimeProfileId && (!omitDefaultProfileId || runtimeProfileId !== descriptor.kind)) {
    entry.runtimeProfileId = runtimeProfileId;
  }
  if (formatted.showProfileName) {
    entry.profileLabel = formatted.profileName;
  }
  return entry;
};

/** Builds `ModelPickerRuntime[]` from active profile targets and their catalog query resources. */
export const buildModelPickerRuntimesFromCatalogs = ({
  runtimeDefinitions,
  profileTargets,
  profiles,
  resources,
  availableKinds,
  enabledProfileIds,
  requireResource = false,
  omitDefaultProfileId = false,
  unavailableReason,
}: {
  runtimeDefinitions: readonly RuntimeDescriptor[];
  profileTargets: readonly RuntimeCatalogProfileTarget[];
  profiles?: readonly RuntimeProfileDescriptorLike[] | undefined;
  resources: readonly RuntimeModelCatalogQueryResource[];
  availableKinds?: ReadonlySet<RuntimeKind> | undefined;
  enabledProfileIds?: ReadonlySet<RuntimeProfileId> | undefined;
  requireResource?: boolean | undefined;
  omitDefaultProfileId?: boolean | undefined;
  unavailableReason?: string | undefined;
}): ModelPickerRuntime[] =>
  profileTargets.flatMap((profile): ModelPickerRuntime[] => {
    const descriptor = runtimeDefinitions.find(
      (candidate) => candidate.kind === profile.runtimeKind,
    );
    if (!descriptor) return [];
    const resource = resources.find(
      (candidate) => candidate.runtimeProfileId === profile.runtimeProfileId,
    );
    if (requireResource && !resource) return [];
    return [
      buildModelPickerRuntimeEntry({
        descriptor,
        runtimeProfileId: profile.runtimeProfileId,
        profiles,
        isEnabledForFavorites: enabledProfileIds
          ? enabledProfileIds.has(profile.runtimeProfileId)
          : availableKinds
            ? availableKinds.has(descriptor.kind)
            : true,
        resource: modelPickerResourceFromCatalogQuery(resource, unavailableReason),
        omitDefaultProfileId,
      }),
    ];
  });

/** Builds `ModelPickerRuntime[]` for an existing session locked to one runtime profile. */
export const buildLockedSessionModelPickerRuntimes = ({
  runtimeDefinitions,
  availableKinds,
  sessionRuntimeKind,
  sessionRuntimeProfileId,
  profiles,
  catalog,
  isLoading,
  error,
  unavailableReason,
  retry,
}: {
  runtimeDefinitions: readonly RuntimeDescriptor[];
  availableKinds: ReadonlySet<RuntimeKind>;
  sessionRuntimeKind: RuntimeKind | undefined;
  sessionRuntimeProfileId: RuntimeProfileId | undefined;
  profiles?: readonly RuntimeProfileDescriptorLike[] | undefined;
  catalog: AgentModelCatalog | null;
  isLoading: boolean;
  error: string | null;
  unavailableReason: string;
  retry: () => Promise<void>;
}): ModelPickerRuntime[] =>
  runtimeDefinitions.map((descriptor): ModelPickerRuntime => {
    const isEnabledForFavorites = availableKinds.has(descriptor.kind);
    if (descriptor.kind !== sessionRuntimeKind) {
      return {
        descriptor,
        isEnabledForFavorites,
        resource: unavailableModelPickerCatalogResource(
          "Start a new session to use another runtime.",
        ),
      };
    }
    return buildModelPickerRuntimeEntry({
      descriptor,
      runtimeProfileId: resolveRuntimeProfileId(descriptor.kind, sessionRuntimeProfileId),
      profiles,
      isEnabledForFavorites,
      resource: toModelPickerCatalogResource({
        catalog,
        isLoading,
        error,
        isAvailable: true,
        unavailableReason,
        retry,
      }),
    });
  });

/** Returns true when `runtime` satisfies an optional runtime-kind or profile lock. */
export const matchesRuntimeProfileLock = (
  runtime: Pick<ModelPickerRuntime, "descriptor" | "runtimeProfileId">,
  lockedRuntimeKind: RuntimeKind | null | undefined,
  lockedRuntimeProfileId?: RuntimeProfileId | null | undefined,
): boolean => {
  if (lockedRuntimeProfileId) {
    return modelPickerRuntimeProfileId(runtime) === lockedRuntimeProfileId;
  }
  if (lockedRuntimeKind) {
    return runtime.descriptor.kind === lockedRuntimeKind;
  }
  return true;
};

/** Returns true when `favorite` targets the same runtime kind and profile as `runtime`. */
export const matchesFavoriteRuntime = (
  runtime: Pick<ModelPickerRuntime, "descriptor" | "runtimeProfileId">,
  favorite: Pick<AgentModelFavorite, "runtimeKind" | "runtimeProfileId">,
): boolean =>
  runtime.descriptor.kind === favorite.runtimeKind &&
  modelPickerRuntimeProfileId(runtime) ===
    resolveRuntimeProfileId(favorite.runtimeKind, favorite.runtimeProfileId);

/** Only favorites that can produce a picker row make the Favorites tab available. */
export const hasAvailableModelPickerFavorites = (
  runtimes: readonly ModelPickerRuntime[],
  favorites: readonly AgentModelFavorite[] | null,
  lockedRuntimeKind?: RuntimeKind | null,
  lockedRuntimeProfileId?: RuntimeProfileId | null,
): boolean =>
  (favorites ?? []).some((favorite) =>
    runtimes.some((runtime) => {
      if (
        !runtime.isEnabledForFavorites ||
        !matchesRuntimeProfileLock(runtime, lockedRuntimeKind, lockedRuntimeProfileId) ||
        !matchesFavoriteRuntime(runtime, favorite)
      )
        return false;
      const catalog = selectableModelPickerCatalog(runtime.resource);
      return !!catalog && !!findCatalogModel(catalog, resolveSavedModelAlias(catalog, favorite));
    }),
  );

export const buildModelPickerSelectionPolicy = (
  lockedRuntimeKind: RuntimeKind | null | undefined,
  lockedRuntimeProfileId?: RuntimeProfileId | null | undefined,
  reason = "An existing session cannot change runtime.",
): ModelPickerSelectionPolicy => {
  if (!lockedRuntimeKind) return { kind: "editable" };
  const policy: ModelPickerSelectionPolicy = {
    kind: "runtime_locked",
    runtimeKind: lockedRuntimeKind,
    reason,
  };
  if (lockedRuntimeProfileId) policy.runtimeProfileId = lockedRuntimeProfileId;
  return policy;
};

export const buildModelPickerValue = (
  selection: AgentModelSelection | null,
  fallbackProfileId?: RuntimeProfileId | null | undefined,
): ModelPickerValue | null => {
  if (!selection?.runtimeKind) return null;
  const value: ModelPickerValue = {
    runtimeKind: selection.runtimeKind,
    providerId: selection.providerId,
    modelId: selection.modelId,
  };
  const activeProfileId = selection.runtimeProfileId ?? fallbackProfileId;
  if (activeProfileId) value.runtimeProfileId = activeProfileId;
  return value;
};

export const formatModelPickerRuntimeLabel = (
  label: string,
  profileLabel?: string | null | undefined,
): string => formatHarnessAndProfileName(label, profileLabel);

export type ModelPickerFavoriteState = {
  favorites: AgentModelFavorite[] | null;
  isLoading: boolean;
  readError: string | null;
  isMutationPending: boolean;
  mutationError: string | null;
  canMutate: boolean;
  toggleFavorite: (
    favorite: ModelPickerValue,
    savedFavorites?: readonly AgentModelFavorite[],
  ) => void;
  retryRead: () => void;
  retryMutation: () => void;
};

export type ModelPickerSelectionPolicy =
  | { kind: "editable" }
  | {
      kind: "runtime_locked";
      runtimeKind: RuntimeKind;
      runtimeProfileId?: RuntimeProfileId | undefined;
      reason: string;
    }
  | {
      kind: "speed_only";
      runtimeKind: RuntimeKind;
      runtimeProfileId?: RuntimeProfileId | undefined;
      reason: string;
    }
  | { kind: "read_only"; reason: string };

export type ModelPickerItem = {
  value: ModelPickerValue;
  runtime: RuntimeDescriptor;
  runtimeProfileId: RuntimeProfileId;
  profileLabel?: string | undefined;
  model: AgentModelCatalog["models"][number];
  savedFavorites: AgentModelFavorite[];
  isFavorite: boolean;
  isEnabledForFavorites: boolean;
  runtimeIndex: number;
  catalogIndex: number;
};

export const modelPickerValueKey = (value: ModelPickerValue): string => modelProfileKey(value);

export const isSameModelPickerValue = (
  left: ModelPickerValue | null,
  right: ModelPickerValue | null,
): boolean => (left && right ? modelProfileKey(left) === modelProfileKey(right) : left === right);

const normalizeSearchTerms = (query: string): string[] =>
  query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);

const scoreField = (field: string, term: string, fieldWeight: number): number | null => {
  const normalized = field.toLocaleLowerCase();
  if (normalized === term) {
    return fieldWeight;
  }
  if (normalized.startsWith(term)) {
    return fieldWeight + 1;
  }
  return normalized.includes(term) ? fieldWeight + 2 : null;
};

const scoreItem = (item: ModelPickerItem, terms: string[]): number | null => {
  const fields: ReadonlyArray<readonly [string, number]> = [
    [item.model.modelName, 0],
    [item.model.modelId, 0],
    [item.model.providerName, 4],
    [item.model.providerId, 4],
    [item.runtime.label, 8],
    [item.runtime.kind, 8],
    ...(item.profileLabel ? ([[item.profileLabel, 7]] as const) : []),
  ];
  let score = 0;
  for (const term of terms) {
    let bestScore: number | null = null;
    for (const [field, weight] of fields) {
      const fieldScore = scoreField(field, term, weight);
      if (fieldScore !== null && (bestScore === null || fieldScore < bestScore)) {
        bestScore = fieldScore;
      }
    }
    if (bestScore === null) {
      return null;
    }
    score += bestScore;
  }
  return score;
};

const compareStableCatalogOrder = (left: ModelPickerItem, right: ModelPickerItem): number =>
  left.runtimeIndex - right.runtimeIndex || left.catalogIndex - right.catalogIndex;

export const buildModelPickerItems = ({
  runtimes,
  favorites,
  activeView,
  searchQuery,
  prioritizeFavorites = true,
  lockedRuntimeKind,
  lockedRuntimeProfileId = null,
}: {
  runtimes: readonly ModelPickerRuntime[];
  favorites: readonly AgentModelFavorite[] | null;
  activeView: ModelPickerView;
  searchQuery: string;
  prioritizeFavorites?: boolean;
  lockedRuntimeKind: RuntimeKind | null;
  lockedRuntimeProfileId?: RuntimeProfileId | null | undefined;
}): ModelPickerItem[] => {
  const terms = normalizeSearchTerms(searchQuery);
  const items = runtimes.flatMap((runtime, runtimeIndex) => {
    const profileId = modelPickerRuntimeProfileId(runtime);
    if (!terms.length && activeView !== "favorites" && activeView !== profileId) return [];
    const catalog = selectableModelPickerCatalog(runtime.resource);
    if (
      !catalog ||
      !matchesRuntimeProfileLock(runtime, lockedRuntimeKind, lockedRuntimeProfileId)
    ) {
      return [];
    }
    // Each favorite belongs to one runtime profile; legacy entries without runtimeProfileId map
    // to the default profile of their runtime.
    const favoritesByModel = new Map<string, AgentModelFavorite[]>();
    for (const favorite of favorites ?? []) {
      if (!matchesFavoriteRuntime(runtime, favorite)) continue;
      const key = modelProfileKey(resolveSavedModelAlias(catalog, favorite));
      favoritesByModel.set(key, [...(favoritesByModel.get(key) ?? []), favorite]);
    }
    return catalog.models.map((model, catalogIndex) => {
      const value: ModelPickerValue = {
        runtimeKind: runtime.descriptor.kind,
        providerId: model.providerId,
        modelId: model.modelId,
      };
      if (runtime.runtimeProfileId !== undefined) {
        value.runtimeProfileId = runtime.runtimeProfileId;
      }
      const savedFavorites = favoritesByModel.get(modelProfileKey(value)) ?? [];
      const item: ModelPickerItem = {
        value,
        runtime: runtime.descriptor,
        runtimeProfileId: profileId,
        model,
        savedFavorites,
        isFavorite: savedFavorites.length > 0,
        isEnabledForFavorites: runtime.isEnabledForFavorites,
        runtimeIndex,
        catalogIndex,
      };
      if (runtime.profileLabel) {
        item.profileLabel = runtime.profileLabel;
      }
      return item;
    });
  });
  const compare = (left: ModelPickerItem, right: ModelPickerItem) =>
    (prioritizeFavorites ? Number(right.isFavorite) - Number(left.isFavorite) : 0) ||
    compareStableCatalogOrder(left, right);
  if (terms.length > 0) {
    return items
      .flatMap((item) => {
        const score = scoreItem(item, terms);
        return score === null ? [] : [{ item, score }];
      })
      .toSorted((left, right) => left.score - right.score || compare(left.item, right.item))
      .map(({ item }) => item);
  }
  if (activeView === "favorites") {
    return items
      .filter((item) => item.isFavorite && item.isEnabledForFavorites)
      .toSorted(compareStableCatalogOrder);
  }
  return prioritizeFavorites ? items.toSorted(compare) : items;
};
