import { useWorkflowSettings } from "@openducktor/frontend-core/queries/workflow-settings";
import type { RuntimeDescriptor, RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { type ReactElement, useMemo } from "react";
import { toast } from "sonner";
import type { ModelPickerFavoriteState } from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { filterRuntimeDefinitionsForDefaultSelection } from "@openducktor/frontend-core/lib/agent-runtime";
import type { RuntimeModelCatalogQueryResource } from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import type { WorkspaceModelDefaultsDraft, WorkspaceModelDefaultsView } from "@/types/state-slices";
import type { ModelDefaultsPresentation, RepoAgentDefaultField } from "./model-defaults-model";
import { RepositoryModelBlock } from "./repository-model-block";
import {
  applyPickedModelDraft,
  REPOSITORY_SPEED_RESET_DESCRIPTION,
  REPOSITORY_SPEED_RESET_NOTICE,
} from "./repository-agent-selection";

const DEFAULT_MODEL = { name: "defaultModel" } as const;

type RepositoryDefaultModelBlockProps = {
  presentation?: ModelDefaultsPresentation;
  runnerId: string | null;
  selectedRepoConfig: WorkspaceModelDefaultsView;
  availableRuntimeDefinitions: RuntimeDescriptor[];
  catalogResources: RuntimeModelCatalogQueryResource[];
  favoriteState: ModelPickerFavoriteState;
  loadingState: {
    isLoadingSettings: boolean;
    isSaving: boolean;
  };
  getCatalogForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => AgentModelCatalog | null;
  isCatalogLoadingForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => boolean;
  onUpdateSelectedRepoConfig: (
    updater: (current: WorkspaceModelDefaultsDraft) => WorkspaceModelDefaultsDraft,
  ) => void;
  onUpdateSelectedRepoDefaultModel: (field: RepoAgentDefaultField, value: string) => void;
  onClearSelectedRepoDefaultModel: () => void;
  placeholder?: string | undefined;
};

export function RepositoryDefaultModelBlock({
  presentation = "settings",
  runnerId,
  selectedRepoConfig,
  availableRuntimeDefinitions,
  catalogResources,
  favoriteState,
  loadingState,
  getCatalogForRuntime,
  isCatalogLoadingForRuntime,
  onUpdateSelectedRepoConfig,
  onUpdateSelectedRepoDefaultModel,
  onClearSelectedRepoDefaultModel,
  placeholder,
}: RepositoryDefaultModelBlockProps): ReactElement {
  const workflows = useWorkflowSettings({ workspaceId: selectedRepoConfig.workspaceId });
  const runtimeDefinitions = useMemo(
    () =>
      filterRuntimeDefinitionsForDefaultSelection(
        availableRuntimeDefinitions,
        workflows.data?.roles.map(({ definition }) => definition) ?? [],
      ),
    [availableRuntimeDefinitions, workflows.data],
  );

  return (
    <RepositoryModelBlock
      presentation={presentation}
      runnerId={runnerId}
      title="Default model"
      description={
        presentation === "creation"
          ? "New sessions start with this model."
          : "Used for new sessions and for task sessions that have no role default."
      }
      optionScope="full"
      value={selectedRepoConfig.defaultModel ?? null}
      runtimeDefinitions={runtimeDefinitions}
      catalogResources={catalogResources}
      favoriteState={favoriteState}
      loadingState={loadingState}
      getCatalogForRuntime={getCatalogForRuntime}
      isCatalogLoadingForRuntime={isCatalogLoadingForRuntime}
      onSelectModel={(value, targetCatalog) =>
        applyPickedModelDraft({
          currentConfig: selectedRepoConfig,
          readCurrent: (config) => config.defaultModel,
          resolveRuntimeKind: (config) => config.defaultModel?.runtimeKind ?? null,
          getCatalogForRuntime,
          targetCatalog,
          value,
          applyNext: (config, next) => ({ ...config, defaultModel: next }),
          updateConfig: onUpdateSelectedRepoConfig,
          onSpeedReset: () =>
            toast.info(REPOSITORY_SPEED_RESET_NOTICE, {
              description: REPOSITORY_SPEED_RESET_DESCRIPTION,
            }),
        })
      }
      onUpdateField={onUpdateSelectedRepoDefaultModel}
      onClear={onClearSelectedRepoDefaultModel}
      sharedTarget={DEFAULT_MODEL}
      placeholder={placeholder}
    />
  );
}
