import {
  type AgentModelDefault,
  defaultRuntimeProfileId,
  type ModelDefaultSlot,
  resolveRuntimeProfileId,
  type RunnerId,
  type RuntimeDescriptor,
} from "@openducktor/contracts";
import { useMemo } from "react";
import { agentModelName } from "../lib/agent-model-presentation";
import { findRuntimeDefinition } from "../lib/agent-runtime";
import type { ModelDefaultDraft, RepoAgentDefaultDraft } from "../lib/repo-agent-defaults";
import type {
  RuntimeCatalogProfileTarget,
  RuntimeModelCatalogQueryResource,
} from "../queries/use-runtime-model-catalogs";
import {
  buildModelPickerRuntimesFromCatalogs,
  findSelectableCatalogForPickerValue,
  type ModelPickerFavoriteState,
  type ModelPickerValue,
} from "../sessions/model-selection/model-picker-model";
import { modelEffortLabel } from "../sessions/model-selection/model-selection-options";
import { useHostRuntimeProfiles } from "../sessions/session-contexts";
import {
  applyRepoAgentDefaultField,
  didResetDefaultSpeed,
  ensureDraftAgentDefault,
  type RepoAgentDefaultField,
  selectPickedModel,
} from "./model-default-draft";
import { buildModelSlotControls } from "./model-slot-controls";

/** What the model pickers of a settings page offer. */
export type ModelSlotSources = {
  /** The runner whose profiles and models the pickers show. Null for all runners. */
  runnerId: RunnerId | null;
  catalogResources: readonly RuntimeModelCatalogQueryResource[];
  favoriteState: ModelPickerFavoriteState;
};

const catalogOf = (
  resources: readonly RuntimeModelCatalogQueryResource[],
  model: Pick<RepoAgentDefaultDraft, "runtimeKind" | "runtimeProfileId"> | null,
) => {
  if (!model?.runtimeKind) return undefined;
  const profileId = resolveRuntimeProfileId(model.runtimeKind, model.runtimeProfileId);
  return resources.find((resource) => resource.runtimeProfileId === profileId);
};

/** The name and the effort of a default model. A model that no catalog lists shows its saved ID. */
export const modelDefaultText = (
  model: AgentModelDefault,
  resources: readonly RuntimeModelCatalogQueryResource[],
): string => {
  const name = agentModelName(model, catalogOf(resources, model)?.catalog);
  return model.variant ? `${name} · ${modelEffortLabel(model.variant)}` : name;
};

/**
 * The state of one default model field. Without an own value, the field shows the model that the
 * default inherits in a muted tone. The options of that model stay open for a change, which then
 * saves an own value.
 */
export function useModelSlot({
  sources: { runnerId, catalogResources },
  runtimeDefinitions,
  slot,
  value: own,
  effective,
  emptyText = slot.kind === "naming" ? "Off" : "Select a model",
  readOnly,
  onChange,
  onSpeedReset,
}: {
  sources: ModelSlotSources;
  runtimeDefinitions: readonly RuntimeDescriptor[];
  slot: ModelDefaultSlot;
  /** The value that the level sets itself. */
  value: RepoAgentDefaultDraft | null;
  /** The model that applies, which the level can inherit. */
  effective: AgentModelDefault | null;
  emptyText?: string | undefined;
  readOnly: boolean;
  onChange: (next: ModelDefaultDraft) => void;
  /** The selected model does not have the speed of the model before it. */
  onSpeedReset?: (() => void) | undefined;
}) {
  const profiles = useHostRuntimeProfiles(runnerId);
  const runtimes = useMemo(
    () =>
      buildModelPickerRuntimesFromCatalogs({
        runtimeDefinitions,
        profileTargets: runtimeDefinitions.flatMap(({ kind }): RuntimeCatalogProfileTarget[] => {
          const targets = catalogResources.filter(({ runtimeKind }) => runtimeKind === kind);
          return targets.length
            ? targets
            : [{ runtimeKind: kind, runtimeProfileId: defaultRuntimeProfileId(kind) }];
        }),
        profiles,
        resources: catalogResources,
        omitDefaultProfileId: true,
      }),
    [catalogResources, profiles, runtimeDefinitions],
  );
  const draft: RepoAgentDefaultDraft | null = own ?? effective;
  // A naming model has only an effort.
  const hasAllOptions = slot.kind !== "naming";
  const value = ensureDraftAgentDefault(draft);
  const runtimeKind = draft?.runtimeKind ?? null;
  const resource = catalogOf(catalogResources, draft);
  const updateField = (field: RepoAgentDefaultField, next: string) => {
    if (!draft || !runtimeKind) return;
    const changed = applyRepoAgentDefaultField({ ...draft, runtimeKind }, field, next);
    // The value that applies already needs no own value.
    if ((changed[field] ?? "") !== (value[field] ?? "")) onChange(changed);
  };
  const controls = buildModelSlotControls({
    value,
    runtimeKind,
    runtimeDescriptor: runtimeKind
      ? findRuntimeDefinition([...runtimeDefinitions], runtimeKind)
      : null,
    catalog: resource?.catalog ?? null,
    isCatalogLoading: resource?.isLoading ?? false,
    isSaving: readOnly,
    onSelectSpeed: (speed) => updateField("speed", speed),
  });
  const select = (picked: ModelPickerValue) => {
    const targetCatalog = findSelectableCatalogForPickerValue(runtimes, picked);
    if (!targetCatalog) return;
    const next = selectPickedModel(draft, picked, targetCatalog, {
      currentCatalog: resource?.catalog ?? null,
      includeSpeed: hasAllOptions,
    });
    if (!next) return;
    onChange(next);
    if (hasAllOptions && didResetDefaultSpeed(draft, next)) onSpeedReset?.();
  };
  return {
    runtimes,
    value,
    controls,
    hasAllOptions,
    /** The own model. `controls` also has the model that the default inherits. */
    selectedValue: own ? controls.selectedPickerValue : null,
    select,
    updateField,
    placeholder: emptyText,
  };
}
