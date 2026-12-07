import { resolveRuntimeProfileId } from "@openducktor/contracts";
import { STANDARD_SPEED } from "@openducktor/core";
import type { RepoAgentDefaultDraft } from "@openducktor/frontend-core/lib/repo-agent-defaults";
import { toPrimaryAgentOptions } from "@openducktor/frontend-core/sessions/model-selection/catalog-select-options";
import type { WorkspaceModelDefaultsDraft } from "@/types/state-slices";
import type { WorkspaceCreationModelSurface } from "./use-workspace-creation-models";

export const getModelWarnings = (
  draft: WorkspaceModelDefaultsDraft,
  surface: WorkspaceCreationModelSurface | undefined,
): string[] => {
  const warnings: string[] = [];
  const definitionsByKind = new Map(
    surface?.availableRuntimeDefinitions.map((definition) => [definition.kind, definition]) ?? [],
  );
  const resourcesByProfile = new Map(
    surface?.catalogResources.map((resource) => [resource.runtimeProfileId, resource]) ?? [],
  );
  const catalogsByProfile = new Map(
    surface?.catalogResources.map((resource) => [
      resource.runtimeProfileId,
      surface.getCatalogForRuntime(resource.runtimeKind, resource.runtimeProfileId),
    ]) ?? [],
  );
  const modelsByKey = new Map(
    [...catalogsByProfile].flatMap(
      ([profileId, catalog]) =>
        catalog?.models.map(
          (model) => [`${profileId}\0${model.providerId}\0${model.modelId}`, model] as const,
        ) ?? [],
    ),
  );
  const entries: ReadonlyArray<readonly [string, RepoAgentDefaultDraft | undefined]> = [
    ["Default model", draft.defaultModel],
    ["Naming model", draft.namingModel],
    ...Object.entries(draft.agentDefaults).map(([role, entry]) => [role, entry] as const),
  ];
  for (const [label, entry] of entries) {
    if (!entry?.runtimeKind || !entry.providerId.trim() || !entry.modelId.trim()) {
      continue;
    }
    const profileId = resolveRuntimeProfileId(entry.runtimeKind, entry.runtimeProfileId);
    const definition = definitionsByKind.get(entry.runtimeKind);
    const resource = resourcesByProfile.get(profileId);
    const catalog = catalogsByProfile.get(profileId);
    const model = modelsByKey.get(`${profileId}\0${entry.providerId}\0${entry.modelId}`);
    if (!definition || !resource?.isEnabled || resource.error || !model) {
      warnings.push(
        `${label} is unavailable. You can save this default and choose an available model before starting a session.`,
      );
      continue;
    }
    if (entry.variant && !model.variants.includes(entry.variant)) {
      warnings.push(
        `${label} has an unavailable effort. Choose an available effort before starting a session.`,
      );
    }
    if (
      definition.capabilities.optionalSurfaces.supportsProfiles &&
      entry.profileId?.trim() &&
      !toPrimaryAgentOptions(catalog ?? null).some(
        (option) => option.value === entry.profileId?.trim(),
      )
    ) {
      warnings.push(
        `${label} has an unavailable agent. Choose an available agent before starting a session.`,
      );
    }
    const speed = entry.speed?.trim();
    if (
      speed &&
      speed !== STANDARD_SPEED &&
      (definition.capabilities.speed.support === "none" ||
        !model.speedLevels?.some((level) => level.id === speed))
    ) {
      warnings.push(
        `${label} has an unavailable speed. Choose an available speed before starting a session.`,
      );
    }
  }
  return warnings;
};
