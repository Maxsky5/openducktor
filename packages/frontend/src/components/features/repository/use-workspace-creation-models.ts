import {
  type AgentModelFavorite,
  type AgentModelFavoriteEdit,
  isDefaultRuntimeProfileId,
  type RuntimeDescriptor,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { modelSettingsLevels, resolveModelDefault } from "@openducktor/core";
import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { filterRuntimeDefinitionsForDefaultSelection } from "@openducktor/frontend-core/lib/agent-runtime";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  type ModelDefaultDraft,
  normalizeRepoAgentDefaultForSave,
} from "@openducktor/frontend-core/lib/repo-agent-defaults";
import { useModelSettings } from "@openducktor/frontend-core/models/use-model-settings";
import { saveModelSettings } from "@openducktor/frontend-core/queries/model-settings";
import {
  deriveActiveRuntimeProfileTargets,
  useRuntimeModelCatalogs,
} from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import { useWorkflowSettings } from "@openducktor/frontend-core/queries/workflow-settings";
import { resolveRecommendedDefaultModel } from "@openducktor/frontend-core/sessions/model-selection/recommended-default-model";
import { useAgentModelFavorites } from "@openducktor/frontend-core/sessions/model-selection/use-agent-model-favorites";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { ModelSlotSources } from "@openducktor/frontend-core/models/use-model-slot";
import type { useWorkspaceCreation } from "./use-workspace-creation";

export type WorkspaceCreationModelSurface = {
  sources: ModelSlotSources;
  runtimeDefinitions: RuntimeDescriptor[];
  errors: string[];
  retry: () => Promise<void>;
};

const NO_PROFILE_IDS: readonly RuntimeProfileId[] = [];

/** The details step already reads the models, so the model step opens with its proposed default. */
export function useWorkspaceCreationModels({
  checkout,
  active,
  saveAgentModelFavorites,
}: {
  checkout: WorkspaceCheckoutRef | null;
  active: boolean;
  saveAgentModelFavorites: (favorites: AgentModelFavoriteEdit) => Promise<AgentModelFavorite[]>;
}): WorkspaceCreationModelSurface {
  const workflows = useWorkflowSettings();
  const favoriteState = useAgentModelFavorites({
    runnerId: checkout?.runnerId ?? null,
    saveAgentModelFavorites,
  });
  const [retryError, setRetryError] = useState<string | null>(null);
  const runtime = useRuntimeAvailabilityContext(checkout?.runnerId);
  const hostProfiles = useHostRuntimeProfiles(checkout?.runnerId);
  const host = useHostClient();
  // A default for all runners uses the built-in profile of a runtime.
  const runtimeProfiles = useMemo(
    () =>
      deriveActiveRuntimeProfileTargets(
        hostProfiles,
        runtime.availableRuntimeDefinitions.map((definition) => definition.kind),
      ).filter(({ runtimeKind, runtimeProfileId }) =>
        isDefaultRuntimeProfileId(runtimeKind, runtimeProfileId),
      ),
    [hostProfiles, runtime.availableRuntimeDefinitions],
  );
  const enabledProfileIds = useMemo(
    () => (active ? runtimeProfiles.map((profile) => profile.runtimeProfileId) : NO_PROFILE_IDS),
    [active, runtimeProfiles],
  );
  const { resources } = useRuntimeModelCatalogs({
    checkout,
    runtimeProfiles,
    enabledProfileIds,
    agentRuntimes: runtime.agentRuntimes,
    loadPreviewModels: host.agentRuntimePreviewModels,
  });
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
    sources: { runnerId: checkout?.runnerId ?? null, catalogResources: resources, favoriteState },
    runtimeDefinitions: filterRuntimeDefinitionsForDefaultSelection(
      runtime.availableRuntimeDefinitions,
      workflows.data?.roles.map(({ definition }) => definition) ?? [],
    ),
    errors,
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

/**
 * Adds the default model to a creation. A new repository uses the global models, so the creation
 * asks only while no global default applies on its runner. It proposes one and saves the choice for
 * all runners. An older host has no global default, so the repository keeps the choice there.
 */
export function useWorkspaceCreationDefaultModel(
  controller: ReturnType<typeof useWorkspaceCreation>,
  surface: WorkspaceCreationModelSurface,
  active: boolean,
) {
  const { isSupported, isLoading, settings, readError, retryRead } = useModelSettings();
  const client = useQueryClient();
  // Only a successful read on a supported host tells that no global default applies.
  const levels = settings && modelSettingsLevels(settings, surface.sources.runnerId);
  const isMissing = !isSupported || (levels !== null && !resolveModelDefault(levels, null));
  // The saved choice gives a global default, and the step stays until the creation ends.
  const asksDefaultModel = controller.stage === "models" || isMissing || isLoading;
  const { runtimeDefinitions } = surface;
  const { catalogResources } = surface.sources;
  const recommended =
    active && asksDefaultModel
      ? resolveRecommendedDefaultModel({ runtimeDefinitions, catalogResources })
      : null;
  const defaultModel: ModelDefaultDraft | null = controller.chosenDefaultModel ?? recommended;
  const saveDefaultModel = async () => {
    const model = normalizeRepoAgentDefaultForSave("default", defaultModel);
    if (!model) return {};
    if (!isSupported) return { defaultModel: model };
    const result = await saveModelSettings(client, {
      edit: { type: "default", runnerId: null, slot: { kind: "default" }, model },
    });
    // A new default turns no model off, so the host has nothing to ask.
    if (result.status !== "saved") throw new Error("The host did not save the default model.");
    return {};
  };
  return {
    ...controller,
    // The saved settings decide the next step, so a failed read stops here.
    canContinue: controller.canContinue && (!isSupported || settings !== null),
    /** Why the host could not tell if a global default applies, or null. */
    modelSettingsError: settings ? null : readError,
    retryModelSettings: retryRead,
    asksDefaultModel,
    /** False on an older host, which keeps the choice on the repository. */
    savesForAllRunners: isSupported,
    defaultModel,
    /** The proposal waits for the models of a preferred runtime. */
    isProposalPending: !defaultModel && catalogResources.some((resource) => resource.isLoading),
    next: () => controller.next(asksDefaultModel),
    skipProvider: () => controller.skipProvider(asksDefaultModel),
    submit: () =>
      controller.submit(controller.stage === "models" ? { saveDefaultModel } : undefined),
  };
}

export type WorkspaceCreationController = ReturnType<typeof useWorkspaceCreationDefaultModel>;
