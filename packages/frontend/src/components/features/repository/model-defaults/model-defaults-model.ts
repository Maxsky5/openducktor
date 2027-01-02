import type { SettingsRepoConfig } from "@openducktor/contracts";
import type { WorkflowSettingsData } from "@openducktor/frontend-core/queries/workflow-settings";
import {
  repositoryWorkflowListing,
  type RepositoryWorkflowFiles,
} from "@/components/features/settings/repository-sharing/repository-sharing-context";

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
  localDefaults: SettingsRepoConfig["agentDefaults"],
): RepositoryRoleRow[] =>
  roles.flatMap((entry): RepositoryRoleRow[] => {
    const listing = repositoryWorkflowListing(entry.origin, files, {
      targets: [{ name: "agentDefaults", entry: entry.role }],
      hasLocalValue: localDefaults[entry.role] != null,
    });
    return listing ? [{ ...entry, ...listing }] : [];
  });
