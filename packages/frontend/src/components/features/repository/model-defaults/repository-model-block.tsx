import type {
  RuntimeDescriptor,
  RuntimeKind,
  RuntimeProfileId,
  SharedSettingTarget,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { type ReactElement, useId } from "react";
import type { ModelPickerFavoriteState } from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import {
  findRuntimeDefinition,
  resolveRuntimeKindSelection,
} from "@openducktor/frontend-core/lib/agent-runtime";
import type { RuntimeModelCatalogQueryResource } from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import {
  SharingControl,
  SharingHint,
} from "@/components/features/settings/repository-sharing/sharing-control";
import { cn } from "@/lib/utils";
import type { RepoAgentDefaultDraft } from "@openducktor/frontend-core/lib/repo-agent-defaults";
import type { ModelPickerValue } from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { ClearModelButton } from "./clear-model-button";
import { ensureDraftAgentDefault, type ModelDefaultsPresentation } from "./model-defaults-model";
import {
  buildRepositoryAgentControls,
  type RepositoryModelOptionScope,
  toRepositoryModelPickerOptions,
} from "./repository-agent-controls";
import { RepositoryModelPickerField } from "./repository-model-picker-field";

export type RepositoryModelBlockProps = {
  presentation?: ModelDefaultsPresentation;
  runnerId: string | null;
  title: string;
  description: string;
  /** Whether the picker exposes profile and speed alongside effort, or effort only. */
  optionScope: RepositoryModelOptionScope;
  value: RepoAgentDefaultDraft | null;
  runtimeDefinitions: RuntimeDescriptor[];
  catalogResources: RuntimeModelCatalogQueryResource[];
  favoriteState: ModelPickerFavoriteState;
  loadingState: { isLoadingSettings: boolean; isSaving: boolean };
  getCatalogForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => AgentModelCatalog | null;
  isCatalogLoadingForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => boolean;
  /** Takes the picker choice. Resolve it with `selectPickedModel` against the current draft. */
  onSelectModel: (value: ModelPickerValue, targetCatalog: AgentModelCatalog) => void;
  onUpdateField: (field: "variant" | "profileId" | "speed", value: string) => void;
  onClear: () => void;
  /** The shared setting of the card. Repository settings show its sharing control. */
  sharedTarget?: SharedSettingTarget;
  placeholder?: string | undefined;
};

/** Selects one model of a runtime, its effort, and optionally its profile and speed. */
export function RepositoryModelBlock({
  presentation = "settings",
  runnerId,
  title,
  description,
  optionScope,
  value: model,
  runtimeDefinitions,
  catalogResources,
  favoriteState,
  loadingState: { isLoadingSettings, isSaving },
  getCatalogForRuntime,
  isCatalogLoadingForRuntime,
  onSelectModel,
  onUpdateField,
  onClear,
  sharedTarget,
  placeholder,
}: RepositoryModelBlockProps): ReactElement {
  const titleId = useId();
  const runtimeKind = resolveRuntimeKindSelection({
    runtimeDefinitions,
    requestedRuntimeKind: model?.runtimeKind ?? null,
  });
  const runtimeDescriptor = runtimeKind
    ? findRuntimeDefinition(runtimeDefinitions, runtimeKind)
    : null;
  const isCatalogLoading = runtimeKind
    ? isCatalogLoadingForRuntime(runtimeKind, model?.runtimeProfileId)
    : false;
  const value = ensureDraftAgentDefault(model);
  const controls = buildRepositoryAgentControls({
    value,
    runtimeKind,
    runtimeDescriptor,
    catalog: runtimeKind ? getCatalogForRuntime(runtimeKind, model?.runtimeProfileId) : null,
    isCatalogLoading,
    isSaving,
    includeSpeed: optionScope === "full",
    onSelectSpeed: (speed) => onUpdateField("speed", speed),
  });
  const pickerOptions = toRepositoryModelPickerOptions({
    controls,
    value,
    optionScope,
    onUpdateField,
  });
  const hasSelection = controls.selectedPickerValue !== null;

  return (
    <section
      aria-labelledby={titleId}
      className={cn(
        "flex min-w-0 flex-col justify-between gap-3",
        presentation === "settings" && "rounded-xl border border-border bg-card p-4",
      )}
    >
      <div className="grid gap-1">
        <div className="flex min-h-6 items-center justify-between gap-3">
          <h3 id={titleId} className="text-sm font-semibold text-foreground">
            {title}
          </h3>
          <div className="flex shrink-0 items-center gap-1">
            {sharedTarget ? <SharingControl target={sharedTarget} label={title} /> : null}
            <ClearModelButton
              presentation={presentation}
              hasSelection={hasSelection}
              disabled={isLoadingSettings || isSaving}
              onClick={onClear}
            />
          </div>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>

      <RepositoryModelPickerField
        runnerId={runnerId}
        runtimeDefinitions={runtimeDefinitions}
        catalogResources={catalogResources}
        value={controls.selectedPickerValue}
        favoriteState={favoriteState}
        options={pickerOptions}
        isReadOnly={isSaving || isLoadingSettings}
        placeholder={placeholder}
        onSelect={onSelectModel}
      />
      {sharedTarget ? <SharingHint target={sharedTarget} /> : null}
    </section>
  );
}
