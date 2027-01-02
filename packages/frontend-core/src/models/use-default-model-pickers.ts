import {
  type ModelDefaultSlot,
  type ModelRef,
  modelRefKey,
  type ModelSettings,
  type RunnerId,
  type RuntimeDescriptor,
  toModelRef,
} from "@openducktor/contracts";
import { catalogWithAvailability, disabledModelsFor, favoriteModelsFor } from "@openducktor/core";
import { useCallback, useMemo } from "react";
import { useRuntimeDefinitionsContext } from "../app-state/app-state-contexts";
import {
  filterRuntimeDefinitionsForDefaultSelection,
  filterRuntimeDefinitionsForRole,
} from "../lib/agent-runtime";
import { useSharedValue } from "../lib/use-shared-value";
import type { WorkflowSettingsRole } from "../queries/workflow-settings";
import type { ModelSlotSources } from "./use-model-slot";
import { combineSharedCatalogs, type RunnerCatalogResource } from "./use-runner-model-catalogs";

/** The runtimes that can run the sessions of a default. */
export const runtimeDefinitionsForSlot = (
  runtimes: RuntimeDescriptor[],
  roles: readonly Pick<WorkflowSettingsRole, "role" | "definition">[],
  slot: ModelDefaultSlot,
): RuntimeDescriptor[] => {
  if (slot.kind === "naming") return runtimes;
  const role = slot.kind === "role" && roles.find((entry) => entry.role === slot.roleId);
  return role
    ? filterRuntimeDefinitionsForRole(runtimes, role.definition)
    : filterRuntimeDefinitionsForDefaultSelection(
        runtimes,
        roles.map(({ definition }) => definition),
      );
};

/** What the pickers of the default models offer in one level. */
export function useDefaultModelPickers({
  settings,
  runnerId,
  resources,
  roles,
  onFavorite,
}: {
  /** The saved settings. A pending edit changes no picker before the host saves it. */
  settings: ModelSettings;
  runnerId: RunnerId | null;
  resources: readonly RunnerCatalogResource[];
  roles: readonly WorkflowSettingsRole[];
  onFavorite: (model: ModelRef, favorite: boolean) => void;
}) {
  const { runtimeDefinitions } = useRuntimeDefinitionsContext();
  /**
   * A runner without catalogs, such as an offline runner, offers the models of the other runners
   * with its own choices.
   */
  const catalogResources = useSharedValue(
    useMemo(() => {
      const own = resources.filter((resource) => resource.runnerId === runnerId);
      return own.length
        ? own
        : combineSharedCatalogs(resources, (runtimeKind, catalog) =>
            catalogWithAvailability(catalog, disabledModelsFor(settings, runnerId, runtimeKind)),
          );
    }, [resources, runnerId, settings]),
  );
  const pickerRuntimes = useSharedValue(
    useMemo(() => {
      const kinds = new Set(catalogResources.map((resource) => resource.runtimeKind));
      return runtimeDefinitions.filter(({ kind }) => kinds.has(kind));
    }, [catalogResources, runtimeDefinitions]),
  );
  const favorites = useSharedValue(
    useMemo(() => favoriteModelsFor(settings, runnerId), [runnerId, settings]),
  );
  const sources = useMemo(
    (): ModelSlotSources => ({
      runnerId,
      catalogResources,
      favoriteState: {
        favorites,
        isLoading: false,
        readError: null,
        isMutationPending: false,
        mutationError: null,
        canMutate: true,
        toggleFavorite: (picked) => {
          const key = modelRefKey(picked);
          onFavorite(
            toModelRef(picked),
            !favorites.some((favorite) => modelRefKey(favorite) === key),
          );
        },
        retryRead: () => {},
        retryMutation: () => {},
      },
    }),
    [catalogResources, favorites, onFavorite, runnerId],
  );
  const runtimeDefinitionsFor = useCallback(
    (slot: ModelDefaultSlot) => runtimeDefinitionsForSlot(pickerRuntimes, roles, slot),
    [pickerRuntimes, roles],
  );
  return { sources, runtimeDefinitionsFor };
}
