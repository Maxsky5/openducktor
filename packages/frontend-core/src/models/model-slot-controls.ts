import type { RuntimeDescriptor, RuntimeKind } from "@openducktor/contracts";
import {
  type AgentModelCatalog,
  findCatalogModel,
  resolveSavedModelAlias,
  STANDARD_SPEED,
} from "@openducktor/core";
import { toPrimaryAgentOptions } from "../sessions/model-selection/catalog-select-options";
import { modelEffortOptions } from "../sessions/model-selection/model-selection-options";
import type { ModelPickerValue } from "../sessions/model-selection/model-picker-model";
import type { SpeedControlModel } from "../sessions/model-selection/use-speed-control";
import type { SelectOption } from "../lib/select-option";
import type { RepoAgentDefaultInput } from "../types/session-slices";

export type ModelSlotControls = {
  selectedPickerValue: ModelPickerValue | null;
  profileOptions: SelectOption[];
  variantOptions: SelectOption[];
  speed: SpeedControlModel | null;
};

/** What the controls of a default model show: its model, effort, agents and speed. */
export const buildModelSlotControls = ({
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
  onSelectSpeed: (speed: string) => void;
}): ModelSlotControls => {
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
            onSelectSpeed(nextSpeed === STANDARD_SPEED ? "" : nextSpeed);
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
