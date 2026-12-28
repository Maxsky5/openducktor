import type { RuntimeDescriptor, RuntimeKind } from "@openducktor/contracts";
import { STANDARD_SPEED } from "@openducktor/core";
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
