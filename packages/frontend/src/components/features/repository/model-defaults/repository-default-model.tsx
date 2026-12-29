import { useWorkflowSettings } from "@openducktor/frontend-core/queries/workflow-settings";
import { type ReactElement, useMemo } from "react";
import { filterRuntimeDefinitionsForDefaultSelection } from "@openducktor/frontend-core/lib/agent-runtime";
import type { WorkspaceModelDefaultsDraft, WorkspaceModelDefaultsView } from "@/types/state-slices";
import type { RepoAgentDefaultField } from "./model-defaults-model";
import { RepositoryModelBlock, type RepositoryModelBlockProps } from "./repository-model-block";
import { applyPickedModelDraft } from "./repository-agent-selection";

const DEFAULT_MODEL = { name: "defaultModel" } as const;

type RepositoryDefaultModelBlockProps = Pick<
  RepositoryModelBlockProps,
  | "presentation"
  | "runnerId"
  | "catalogResources"
  | "favoriteState"
  | "loadingState"
  | "getCatalogForRuntime"
  | "isCatalogLoadingForRuntime"
> & {
  selectedRepoConfig: WorkspaceModelDefaultsView;
  availableRuntimeDefinitions: RepositoryModelBlockProps["runtimeDefinitions"];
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
        })
      }
      onUpdateField={onUpdateSelectedRepoDefaultModel}
      onClear={onClearSelectedRepoDefaultModel}
      sharedTarget={DEFAULT_MODEL}
      placeholder={placeholder}
    />
  );
}
