import { modelEffortOptions } from "@openducktor/frontend-core/sessions/model-selection/model-selection-options";
import type { RuntimeDescriptor, RuntimeKind } from "@openducktor/contracts";
import { type AgentModelCatalog, STANDARD_SPEED } from "@openducktor/core";
import { catalogModelOptionValue } from "@openducktor/frontend-core/sessions/model-selection/catalog-select-options";
import type { ComboboxOption } from "@/components/ui/combobox";
import {
  repositoryWorkflowListing,
  type RepositoryWorkflowFiles,
} from "@/components/features/settings/repository-sharing/repository-sharing-context";
import type { WorkflowSettingsData } from "@openducktor/frontend-core/queries/workflow-settings";
import { resolveRuntimeKindSelection } from "@openducktor/frontend-core/lib/agent-runtime";
import {
  pickRepoAgentDefault,
  type RepoAgentDefaultDraft,
} from "@openducktor/frontend-core/lib/repo-agent-defaults";
import type {
  RepoAgentDefaultInput,
  RepoSettingsInput,
  WorkspaceModelDefaultsDraft,
} from "@/types/state-slices";

/** Settings show each model in a card. Workspace creation shows plain fields. */
export type ModelDefaultsPresentation = "settings" | "creation";

export type RepoDefaultRole = keyof RepoSettingsInput["agentDefaults"];
export type RepoAgentDefaultsInput = Partial<
  Record<RepoDefaultRole, RepoAgentDefaultDraft | null | undefined>
>;

export type RepoAgentDefaultField =
  | "runtimeKind"
  | "runtimeProfileId"
  | "providerId"
  | "modelId"
  | "variant"
  | "profileId"
  | "speed";

export const ensureDraftAgentDefault = (
  value: RepoAgentDefaultDraft | null | undefined,
): RepoAgentDefaultInput => {
  const draft: RepoAgentDefaultInput = {
    providerId: value?.providerId ?? "",
    modelId: value?.modelId ?? "",
    variant: value?.variant ?? "",
    profileId: value?.profileId ?? "",
  };
  if (value?.runtimeKind) draft.runtimeKind = value.runtimeKind;
  if (value?.runtimeProfileId) draft.runtimeProfileId = value.runtimeProfileId;
  const speed = value?.speed?.trim();
  if (speed && speed !== STANDARD_SPEED) draft.speed = speed;
  return draft;
};

export const applyRepoAgentDefaultField = <T extends RepoAgentDefaultDraft>(
  current: T,
  field: RepoAgentDefaultField,
  value: string,
): T => {
  if (field === "speed") {
    const trimmed = value.trim();
    const next: T = { ...current };
    delete next.speed;
    if (trimmed && trimmed !== STANDARD_SPEED) {
      next.speed = trimmed;
    }
    return next;
  }
  if (field === "runtimeProfileId") {
    const trimmed = value.trim();
    const next: T = { ...current };
    delete next.runtimeProfileId;
    if (trimmed) {
      next.runtimeProfileId = trimmed;
    }
    return next;
  }
  return { ...current, [field]: value };
};

export const selectedModelKey = (value: { providerId: string; modelId: string } | null): string => {
  if (!value?.providerId || !value.modelId) return "";
  return `${value.providerId}/${value.modelId}`;
};

export const selectedModelKeyForRole = (
  agentDefaults: RepoAgentDefaultsInput,
  role: RepoDefaultRole,
): string => selectedModelKey(agentDefaults[role] ?? null);

export const findCatalogModel = (
  catalog: AgentModelCatalog | null,
  modelKey: string,
): AgentModelCatalog["models"][number] | null =>
  catalog?.models.find(
    (entry) => entry.id === modelKey || catalogModelOptionValue(entry) === modelKey,
  ) ?? null;

export const toVariantOptionsForModelKey = (
  catalog: AgentModelCatalog | null,
  modelKey: string,
): ComboboxOption[] => {
  const model = findCatalogModel(catalog, modelKey);
  if (!model) return [];
  return modelEffortOptions(model);
};

export const toRoleVariantOptions = (
  catalog: AgentModelCatalog | null,
  agentDefaults: RepoAgentDefaultsInput,
  role: RepoDefaultRole,
): ComboboxOption[] =>
  toVariantOptionsForModelKey(catalog, selectedModelKeyForRole(agentDefaults, role));

export const resolveRepoAgentDefaultRuntimeKind = ({
  selectedRepoConfig,
  runtimeDefinitions,
  role,
}: {
  selectedRepoConfig: WorkspaceModelDefaultsDraft;
  runtimeDefinitions: RuntimeDescriptor[];
  role: RepoDefaultRole;
}): RuntimeKind | null => {
  const requestedRuntimeKind =
    pickRepoAgentDefault(selectedRepoConfig.agentDefaults[role], selectedRepoConfig.defaultModel)
      ?.runtimeKind ?? null;
  return resolveRuntimeKindSelection({ runtimeDefinitions, requestedRuntimeKind });
};

/** A role row of the agent defaults. A role whose workflow left the checkout has `workflowGone`. */
export type RepositoryRoleRow = WorkflowSettingsData["roles"][number] & {
  readonly workflowGone: boolean;
};

/**
 * The role rows of the agent defaults: each host role, and each bundled role of a repository
 * workflow that `repositoryWorkflowListing` lists for the model of the role.
 */
export const repositoryRoleRows = (
  roles: WorkflowSettingsData["roles"],
  files: RepositoryWorkflowFiles | null,
  localDefaults: WorkspaceModelDefaultsDraft["agentDefaults"],
): RepositoryRoleRow[] =>
  roles.flatMap((entry): RepositoryRoleRow[] => {
    const listing = repositoryWorkflowListing(entry.origin, files, {
      targets: [{ name: "agentDefaults", entry: entry.role }],
      hasLocalValue: localDefaults[entry.role] != null,
    });
    return listing ? [{ ...entry, ...listing }] : [];
  });
