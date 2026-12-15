import {
  resolveRuntimeProfileId,
  defaultRuntimeProfileId,
  type RuntimeDescriptor,
} from "@openducktor/contracts";
import { disabledSelectionMessage, type AgentModelCatalog } from "@openducktor/core";
import { type ReactElement, useMemo } from "react";
import {
  ModelPicker,
  type ModelPickerOptionsPane,
} from "@/components/features/agents/model-picker";
import {
  buildModelPickerRuntimesFromCatalogs,
  findSelectableCatalogForPickerValue,
  type ModelPickerFavoriteState,
  type ModelPickerValue,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import type {
  RuntimeCatalogProfileTarget,
  RuntimeModelCatalogQueryResource,
} from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";

type RepositoryModelPickerFieldProps = {
  runtimeDefinitions: RuntimeDescriptor[];
  catalogResources: RuntimeModelCatalogQueryResource[];
  value: ModelPickerValue | null;
  favoriteState: ModelPickerFavoriteState;
  options: ModelPickerOptionsPane;
  isReadOnly: boolean;
  isLoadingCatalog: boolean;
  placeholder?: string;
  onSelect: (value: ModelPickerValue, targetCatalog: AgentModelCatalog) => void;
};

export function RepositoryModelPickerField({
  runtimeDefinitions,
  catalogResources,
  value,
  favoriteState,
  options,
  isReadOnly,
  isLoadingCatalog,
  placeholder = "Select a model",
  onSelect,
}: RepositoryModelPickerFieldProps): ReactElement {
  const profiles = useHostRuntimeProfiles();
  const runtimes = useMemo(() => {
    const profileTargets = runtimeDefinitions.flatMap(
      (descriptor): RuntimeCatalogProfileTarget[] => {
        const matchingResources = catalogResources.filter(
          (candidate) => candidate.runtimeKind === descriptor.kind,
        );
        if (matchingResources.length === 0) {
          return [
            {
              runtimeKind: descriptor.kind,
              runtimeProfileId: defaultRuntimeProfileId(descriptor.kind),
            },
          ];
        }
        return matchingResources.map((resource) => ({
          runtimeKind: descriptor.kind,
          runtimeProfileId: resource.runtimeProfileId,
        }));
      },
    );
    return buildModelPickerRuntimesFromCatalogs({
      runtimeDefinitions,
      profileTargets,
      profiles,
      resources: catalogResources,
      omitDefaultProfileId: true,
    });
  }, [catalogResources, profiles, runtimeDefinitions]);

  const profile = value && resolveRuntimeProfileId(value.runtimeKind, value.runtimeProfileId);
  const disabled =
    value &&
    disabledSelectionMessage(
      catalogResources.find((item) => item.runtimeProfileId === profile)?.catalog,
      value,
    );
  return (
    <>
      <ModelPicker
        triggerVariant="form"
        runtimes={runtimes}
        value={value}
        favoriteState={favoriteState}
        options={options}
        selectionPolicy={
          isReadOnly
            ? { kind: "read_only", reason: "Settings are being saved or loaded." }
            : { kind: "editable" }
        }
        placeholder={isLoadingCatalog ? "Loading models…" : placeholder}
        onValueChange={(selectedValue) => {
          const catalog = findSelectableCatalogForPickerValue(runtimes, selectedValue);
          if (!catalog) {
            return;
          }
          onSelect(selectedValue, catalog);
        }}
      />
      {disabled && (
        <p role="status" className="wrap-anywhere text-xs text-warning-muted">
          {disabled}
        </p>
      )}
    </>
  );
}
