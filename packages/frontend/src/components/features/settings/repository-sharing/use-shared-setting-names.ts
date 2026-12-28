import {
  parsePromptOverrideKey,
  parseRepositoryRoleId,
  parseRepositoryWorkflowId,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import {
  type AgentModelCatalog,
  findCatalogModel,
  resolveSavedModelAlias,
} from "@openducktor/core";
import {
  useWorkflowSettings,
  type WorkflowSettingsData,
} from "@openducktor/frontend-core/queries/workflow-settings";
import { workflowListLabel } from "@openducktor/frontend-core/tasks/presentation/workflow-version-label";
import { NAMING_PROMPT_TEMPLATES, workflowPromptTemplates } from "@openducktor/workflows";
import { useMemo } from "react";
import type { SharedSettingNames } from "./shared-setting-text";

/** The catalog of a runtime that Settings loaded, or null while it loads or after it failed. */
export type CatalogForRuntime = (
  runtimeKind: RuntimeKind,
  runtimeProfileId?: RuntimeProfileId,
) => AgentModelCatalog | null;

const noCatalog: CatalogForRuntime = () => null;

/** An owner that this host does not list, with repository IDs shortened to their authored parts. */
const ownerIdText = (ownerId: string) => {
  const role = parseRepositoryRoleId(ownerId);
  if (role) return `${role.authoredWorkflowId} / ${role.authoredRoleId}`;
  return parseRepositoryWorkflowId(ownerId)?.authoredWorkflowId ?? ownerId;
};

const namesOf = (
  settings: WorkflowSettingsData | undefined,
  getCatalogForRuntime: CatalogForRuntime,
): SharedSettingNames => {
  const role = (roleId: string) =>
    settings?.roles.find((entry) => entry.role === roleId)?.label ?? ownerIdText(roleId);
  const prompt = (key: string) => {
    const target = parsePromptOverrideKey(key);
    if (!target) return key;
    if (target.ownerKind === "role") return `${role(target.ownerId)} instructions`;
    if (target.ownerKind === "feature")
      return (
        NAMING_PROMPT_TEMPLATES.find(({ id }) => id === target.promptId)?.label ?? target.promptId
      );
    const workflow = settings?.latestWorkflows.find(
      ({ reference }) => reference.id === target.ownerId,
    );
    if (!workflow) return `${ownerIdText(target.ownerId)} · ${target.promptId}`;
    const label =
      workflowPromptTemplates(workflow).find(({ id }) => id === target.promptId)?.label ??
      target.promptId;
    return `${workflowListLabel(workflow)} · ${label}`;
  };
  return {
    role,
    prompt,
    model: (model) => {
      const catalog = getCatalogForRuntime(model.runtimeKind, model.runtimeProfileId);
      const listed = catalog && findCatalogModel(catalog, resolveSavedModelAlias(catalog, model));
      return [
        RUNTIME_DESCRIPTORS_BY_KIND[model.runtimeKind].label,
        listed?.modelName ?? model.modelId,
        model.variant,
      ]
        .filter(Boolean)
        .join(" · ");
    },
  };
};

/**
 * The names of the settings of a repository: the model names of the runtime catalogs, and the role,
 * workflow, and prompt labels of the workflows that the repository can use. A model that the
 * catalog does not list, or an owner that the host does not list, keeps its ID.
 */
export const useSharedSettingNames = ({
  workspaceId,
  getCatalogForRuntime = noCatalog,
}: {
  /** Undefined outside Repository settings. */
  workspaceId: string | undefined;
  /** Model IDs show when the caller loads no catalog. */
  getCatalogForRuntime?: CatalogForRuntime;
}): SharedSettingNames => {
  const settings = useWorkflowSettings({ workspaceId }).data;
  return useMemo(() => namesOf(settings, getCatalogForRuntime), [settings, getCatalogForRuntime]);
};
