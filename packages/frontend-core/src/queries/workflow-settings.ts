import { latestWorkflowRevisions, type CompiledWorkflowCatalog } from "@openducktor/workflows";
import type { AgentRoleDefinition, WorkflowOrigin } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { workflowCatalogQueryOptions } from "./workflows";

/**
 * The state notifications of the latest workflow versions, once per kind. Workflows that share a
 * state share its notification kind and its setting.
 */
const workflowNotificationsOf = (latestWorkflows: ReturnType<typeof latestWorkflowRevisions>) => {
  const notifications = new Map<
    string,
    NonNullable<(typeof latestWorkflows)[number]["definition"]["states"][number]["notification"]>
  >();
  for (const workflow of latestWorkflows)
    for (const { notification } of workflow.definition.states)
      if (notification && !notifications.has(notification.kind))
        notifications.set(notification.kind, notification);
  return [...notifications.values()];
};

/** A role that Settings configure. A role that a repository workflow bundles has its origin. */
export type WorkflowSettingsRole = {
  readonly role: string;
  readonly label: string;
  readonly definition: AgentRoleDefinition;
  readonly origin?: WorkflowOrigin;
};

/**
 * The workspace of a repository view. Its repository workflows show next to the host workflows.
 * A global view names none and shows only host workflows.
 */
export type WorkflowSettingsScope = { readonly workspaceId?: string | undefined };

/**
 * The latest version of each workflow that a view of the scope lists: every host workflow, and the
 * repository workflows of the scope workspace.
 */
export const scopedLatestWorkflows = (
  catalog: CompiledWorkflowCatalog,
  { workspaceId }: WorkflowSettingsScope,
) =>
  latestWorkflowRevisions([...catalog.workflows.values()]).filter(
    ({ origin }) => origin === undefined || origin.workspaceId === workspaceId,
  );

/**
 * Every host role, and the bundled roles of the repository workflows of `latestWorkflows`. A
 * bundled role shows with the name of its workflow, only in the repository that shares it.
 */
export const scopedRoles = (
  catalog: CompiledWorkflowCatalog,
  latestWorkflows: ReturnType<typeof scopedLatestWorkflows>,
): WorkflowSettingsRole[] => [
  ...catalog.roles.map((definition) => ({
    role: definition.id,
    label: definition.label,
    definition,
  })),
  ...latestWorkflows.flatMap(({ origin, bundledRoles, definition: workflow }) =>
    origin
      ? (bundledRoles ?? []).map((definition) => ({
          role: definition.id,
          label: `${definition.label} (${workflow.label})`,
          definition,
          origin,
        }))
      : [],
  ),
];

/**
 * The workflows and the roles that Settings configure in the scope: the workflows of
 * `scopedLatestWorkflows`, every host role, and the bundled roles of the repository workflows of the
 * scope workspace. The notification kinds come from every workflow, because their settings are
 * global and apply to the states of repository workflows too.
 */
export const workflowSettingsData = (
  catalog: CompiledWorkflowCatalog,
  { workspaceId }: WorkflowSettingsScope = {},
) => {
  const latestWorkflows = scopedLatestWorkflows(catalog, { workspaceId });
  return {
    latestWorkflows,
    workflowNotifications: workflowNotificationsOf(
      latestWorkflowRevisions([...catalog.workflows.values()]),
    ),
    roles: scopedRoles(catalog, latestWorkflows),
  };
};
export type WorkflowSettingsData = ReturnType<typeof workflowSettingsData>;
export const useWorkflowSettings = ({ workspaceId }: WorkflowSettingsScope = {}) => {
  const select = useCallback(
    (catalog: CompiledWorkflowCatalog) => workflowSettingsData(catalog, { workspaceId }),
    [workspaceId],
  );
  return useQuery({ ...workflowCatalogQueryOptions(), select });
};
