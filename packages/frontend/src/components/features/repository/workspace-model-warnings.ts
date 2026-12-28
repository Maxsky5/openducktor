import { resolveRuntimeProfileId } from "@openducktor/contracts";
import { STANDARD_SPEED } from "@openducktor/core";
import type { RepoAgentDefaultDraft } from "@openducktor/frontend-core/lib/repo-agent-defaults";
import { toPrimaryAgentOptions } from "@openducktor/frontend-core/sessions/model-selection/catalog-select-options";
import type { WorkspaceModelDefaultsDraft } from "@/types/state-slices";
import type { WorkspaceCreationModelSurface } from "./use-workspace-creation-models";

export const getModelWarnings = (
  draft: WorkspaceModelDefaultsDraft,
  surface: WorkspaceCreationModelSurface,
): string[] => {
  const warnings: string[] = [];
  const definitions = new Map(surface.availableRuntimeDefinitions.map((item) => [item.kind, item]));
  const resources = new Map(surface.catalogResources.map((item) => [item.runtimeProfileId, item]));
  const labels = new Map(surface.roles.map((item) => [item.role, item.label]));
  const entries: ReadonlyArray<readonly [string, RepoAgentDefaultDraft | undefined]> = [
    ["Default model", draft.defaultModel],
    ["Naming model", draft.namingModel],
    ...Object.entries(draft.agentDefaults).map(
      ([role, entry]) => [labels.get(role) ?? role, entry] as const,
    ),
  ];
  for (const [label, entry] of entries) {
    if (!entry?.runtimeKind || !entry.providerId.trim() || !entry.modelId.trim()) {
      continue;
    }
    const profileId = resolveRuntimeProfileId(entry.runtimeKind, entry.runtimeProfileId);
    const definition = definitions.get(entry.runtimeKind);
    const resource = resources.get(profileId);
    const catalog = surface.getCatalogForRuntime(entry.runtimeKind, profileId);
    if (!catalog && resource?.isLoading) continue;
    const model = catalog?.models.find(
      (item) => item.providerId === entry.providerId && item.modelId === entry.modelId,
    );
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
