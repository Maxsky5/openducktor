import {
  sharedRepoSettingsSaveInputSchema,
  sharedRepoSettingsTrustInputSchema,
  workflowLibraryInputSchemas,
  runnerWorkspaceRefSchema,
  type RepoSharedSettingsReview,
  type SharedFileSaveResult,
  type SharedRepoSettingsSaveInput,
  type SharedRepoSettingsTrustInput,
  type WorkflowLibraryInputs,
  type WorkflowRepositoryVersions,
  type RunnerWorkspaceRef,
} from "@openducktor/contracts";
import type { HostCommandInvoke } from "./invoke-utils";

/** The shared settings file and the shared workflow files of a checkout. */
export class HostSharedRepoFilesClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  workspaceGetSharedRepoSettings(scope: RunnerWorkspaceRef): Promise<RepoSharedSettingsReview> {
    return this.invokeFn(
      "workspace_get_shared_repo_settings",
      runnerWorkspaceRefSchema.parse(scope),
    );
  }

  workspaceSaveSharedRepoSettings(
    input: SharedRepoSettingsSaveInput,
  ): Promise<SharedFileSaveResult> {
    return this.invokeFn(
      "workspace_save_shared_repo_settings",
      sharedRepoSettingsSaveInputSchema.parse(input),
    );
  }

  workspaceSetSharedRepoSettingsTrust(
    input: SharedRepoSettingsTrustInput,
  ): Promise<RepoSharedSettingsReview> {
    return this.invokeFn(
      "workspace_set_shared_repo_settings_trust",
      sharedRepoSettingsTrustInputSchema.parse(input),
    );
  }

  workflowRepositorySave(
    input: WorkflowLibraryInputs["workflow_repository_save"],
  ): Promise<SharedFileSaveResult> {
    return this.invokeFn(
      "workflow_repository_save",
      workflowLibraryInputSchemas.workflow_repository_save.parse(input),
    );
  }

  workflowRepositoryVersions(
    input: WorkflowLibraryInputs["workflow_repository_versions"],
  ): Promise<WorkflowRepositoryVersions> {
    return this.invokeFn(
      "workflow_repository_versions",
      workflowLibraryInputSchemas.workflow_repository_versions.parse(input),
    );
  }

  async workflowRepositoryRemove(
    input: WorkflowLibraryInputs["workflow_repository_remove"],
  ): Promise<void> {
    await this.invokeFn(
      "workflow_repository_remove",
      workflowLibraryInputSchemas.workflow_repository_remove.parse(input),
    );
  }
}
