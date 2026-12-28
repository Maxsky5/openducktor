import type {
  AgentModelFavorite,
  RuntimeDescriptor,
  RuntimeKind,
  RuntimeProfileId,
  AgentModelFavoriteEdit,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { useMemo, useState } from "react";
import { filterRuntimeDefinitionsForDefaultSelection } from "@openducktor/frontend-core/lib/agent-runtime";
import { useWorkflowSettings } from "@openducktor/frontend-core/queries/workflow-settings";
import type { ModelPickerFavoriteState } from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { resolveRecommendedDefaultModel } from "@openducktor/frontend-core/sessions/model-selection/recommended-default-model";
import { useAgentModelFavorites } from "@openducktor/frontend-core/sessions/model-selection/use-agent-model-favorites";
import {
  findRuntimeCatalogResource,
  type RuntimeModelCatalogQueryResource,
} from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useModelCatalogPreview } from "@openducktor/frontend-core/queries/use-model-catalog-preview";
import type { WorkspaceCreationController } from "./use-workspace-creation";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";

export type WorkspaceCreationModelSurface = {
  runnerId: string | null;
  availableRuntimeDefinitions: RuntimeDescriptor[];
  catalogResources: RuntimeModelCatalogQueryResource[];
  favoriteState: ModelPickerFavoriteState;
  errors: string[];
  getCatalogForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => AgentModelCatalog | null;
  isCatalogLoadingForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => boolean;
  retry: () => Promise<void>;
};

export function useWorkspaceCreationModels({
  checkout,
  active,
  saveAgentModelFavorites,
}: {
  checkout: WorkspaceCheckoutRef | null;
  active: boolean;
  saveAgentModelFavorites: (favorites: AgentModelFavoriteEdit) => Promise<AgentModelFavorite[]>;
}): WorkspaceCreationModelSurface {
  const favoriteState = useAgentModelFavorites({
    runnerId: checkout?.runnerId ?? null,
    saveAgentModelFavorites,
  });
  const [retryError, setRetryError] = useState<string | null>(null);
  const { runtime, resources } = useModelCatalogPreview(checkout, active);
  const errors = [
    ...(runtime.runtimeDefinitionsError
      ? [`Runtime definitions: ${runtime.runtimeDefinitionsError}`]
      : []),
    ...(runtime.runtimeSettingsError ? [`Runtime settings: ${runtime.runtimeSettingsError}`] : []),
    ...resources.flatMap((resource) =>
      resource.error ? [`${resource.runtimeKind}: ${resource.error}`] : [],
    ),
    ...(retryError ? [retryError] : []),
  ];

  return {
    runnerId: checkout?.runnerId ?? null,
    availableRuntimeDefinitions: runtime.availableRuntimeDefinitions,
    catalogResources: resources,
    favoriteState,
    errors,
    getCatalogForRuntime: (runtimeKind, runtimeProfileId) => {
      const resource = findRuntimeCatalogResource(resources, runtimeKind, runtimeProfileId);
      return resource?.isEnabled ? resource.catalog : null;
    },
    isCatalogLoadingForRuntime: (runtimeKind, runtimeProfileId) =>
      findRuntimeCatalogResource(resources, runtimeKind, runtimeProfileId)?.isLoading ?? false,
    retry: async () => {
      setRetryError(null);
      try {
        if (runtime.runtimeDefinitionsError) await runtime.refreshRuntimeDefinitions();
        if (runtime.runtimeSettingsError) await runtime.refreshRuntimeSettings();
        await Promise.all(
          resources
            .filter((resource) => resource.isEnabled && resource.error)
            .map((resource) => resource.retry()),
        );
      } catch (cause) {
        setRetryError(errorMessage(cause));
      }
    },
  };
}

export function useWorkspaceCreationWithRecommendedDefault(
  controller: WorkspaceCreationController,
  modelSurface?: WorkspaceCreationModelSurface,
): WorkspaceCreationController {
  const workflows = useWorkflowSettings();
  const defaultRuntimeDefinitions = useMemo(
    () =>
      modelSurface
        ? filterRuntimeDefinitionsForDefaultSelection(
            modelSurface.availableRuntimeDefinitions,
            workflows.data?.roles.map(({ definition }) => definition) ?? [],
          )
        : [],
    [modelSurface, workflows.data],
  );
  const recommendedDefault = useMemo(
    () =>
      modelSurface
        ? resolveRecommendedDefaultModel({
            runtimeDefinitions: defaultRuntimeDefinitions,
            catalogResources: modelSurface.catalogResources,
          })
        : null,
    [defaultRuntimeDefinitions, modelSurface],
  );
  const shouldApplyRecommended =
    !controller.defaultModelTouched &&
    !controller.modelDraft.defaultModel &&
    recommendedDefault !== null;

  const effectiveModelDraft = useMemo(
    () =>
      shouldApplyRecommended
        ? { ...controller.modelDraft, defaultModel: { ...recommendedDefault } }
        : controller.modelDraft,
    [controller.modelDraft, recommendedDefault, shouldApplyRecommended],
  );

  if (!shouldApplyRecommended) {
    return controller;
  }

  return {
    ...controller,
    modelDraft: effectiveModelDraft,
    updateModelDraft: (updater) =>
      controller.updateModelDraft((current) =>
        updater(
          !current.defaultModel ? { ...current, defaultModel: { ...recommendedDefault } } : current,
        ),
      ),
    submit: () => controller.submit(recommendedDefault),
  };
}
