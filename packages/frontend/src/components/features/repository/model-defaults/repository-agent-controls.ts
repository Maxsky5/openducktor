import type { RuntimeDescriptor, RuntimeKind } from "@openducktor/contracts";
import {
  type AgentModelCatalog,
  findCatalogModel,
  resolveSavedModelAlias,
  STANDARD_SPEED,
} from "@openducktor/core";
import { toPrimaryAgentOptions } from "@openducktor/frontend-core/sessions/model-selection/catalog-select-options";
import { modelEffortOptions } from "@openducktor/frontend-core/sessions/model-selection/model-selection-options";
import type { ModelPickerValue } from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import type { SpeedControlModel } from "@openducktor/frontend-core/sessions/model-selection/use-speed-control";
import type { ModelPickerOptionsPane } from "@/components/features/agents/model-picker";
import type { ComboboxOption } from "@/components/ui/combobox";

import type { RepoAgentDefaultInput } from "@/types/state-slices";

export type RepositoryAgentControls = {
  selectedPickerValue: ModelPickerValue | null;
  profileOptions: ComboboxOption[];
  variantOptions: ComboboxOption[];
  speed: SpeedControlModel | null;
};

export const buildRepositoryAgentControls = ({
  value,
  runtimeKind,
  runtimeDescriptor,
  catalog,
  isCatalogLoading,
  isSaving,
  onSelectSpeed,
}: {
  value: RepoAgentDefaultInput;
  runtimeKind: RuntimeKind | null;
  runtimeDescriptor: RuntimeDescriptor | null;
  catalog: AgentModelCatalog | null;
  isCatalogLoading: boolean;
  isSaving: boolean;
  onSelectSpeed?: (speed: string) => void;
}): RepositoryAgentControls => {
  const current = catalog ? resolveSavedModelAlias(catalog, value) : value;
  let selectedPickerValue: ModelPickerValue | null = null;
  if (runtimeKind && current.providerId && current.modelId) {
    selectedPickerValue = {
      runtimeKind,
      providerId: current.providerId,
      modelId: current.modelId,
    };
    if (value.runtimeProfileId) {
      selectedPickerValue.runtimeProfileId = value.runtimeProfileId;
    }
  }
  const supportsVariants =
    runtimeDescriptor?.capabilities.optionalSurfaces.supportsVariants === true;
  const supportsSpeed =
    runtimeDescriptor !== null && runtimeDescriptor.capabilities.speed.support !== "none";
  const catalogModel = findCatalogModel(catalog, current);
  const variantOptions = supportsVariants && catalogModel ? modelEffortOptions(catalogModel) : [];

  const activeSpeed = value.speed?.trim() || STANDARD_SPEED;
  const speedLevels = supportsSpeed && catalogModel ? (catalogModel.speedLevels ?? []) : [];
  const blockedReason =
    catalog?.speedAvailability?.status === "blocked"
      ? catalog.speedAvailability.reason.message
      : undefined;
  const speed: SpeedControlModel | null =
    supportsSpeed &&
    selectedPickerValue &&
    (speedLevels.length > 0 || activeSpeed !== STANDARD_SPEED)
      ? {
          key: `${selectedPickerValue.runtimeProfileId ?? selectedPickerValue.runtimeKind}|${selectedPickerValue.providerId}|${selectedPickerValue.modelId}`,
          choice: activeSpeed,
          levels: speedLevels,
          blockedReason,
          disabled: isCatalogLoading || isSaving,
          pending: false,
          error: null,
          onChange: (nextSpeed: string) => {
            onSelectSpeed?.(nextSpeed === STANDARD_SPEED ? "" : nextSpeed);
          },
        }
      : null;

  return {
    selectedPickerValue,
    profileOptions: toPrimaryAgentOptions(catalog),
    variantOptions,
    speed,
  };
};

export type RepositoryModelOptionScope = "full" | "effort_only";

export const toRepositoryModelPickerOptions = ({
  controls,
  value,
  optionScope,
  onUpdateField,
}: {
  controls: RepositoryAgentControls;
  value: Pick<RepoAgentDefaultInput, "variant" | "profileId">;
  optionScope: RepositoryModelOptionScope;
  onUpdateField: (field: "variant" | "profileId", nextValue: string) => void;
}): ModelPickerOptionsPane => {
  const options: ModelPickerOptionsPane = {
    effort: {
      options: controls.variantOptions,
      value: value.variant || undefined,
      onSelect: (variant) => onUpdateField("variant", variant),
    },
  };
  if (optionScope === "full") {
    options.profile = {
      options: controls.profileOptions,
      value: value.profileId || undefined,
      onSelect: (profileId) => onUpdateField("profileId", profileId),
    };
    options.speed = {
      control: controls.speed,
    };
  }
  return options;
};
