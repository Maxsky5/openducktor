import {
  sharedRepoSettingsSaveInputSchema,
  sharedRepoSettingsTrustInputSchema,
  workflowLibraryInputSchemas,
  runnerWorkspaceRefSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { SharedRepoFilesService } from "../../application/workspaces/shared-repo-files-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { decodeCommandInput } from "./command-inputs";

/** The commands of the shared settings file and the shared workflow files of a checkout. */
export const createSharedRepoFilesCommandHandlers = (service: SharedRepoFilesService) =>
  ({
    workspace_get_shared_repo_settings: (args) =>
      decodeCommandInput(runnerWorkspaceRefSchema, args, "workspace_get_shared_repo_settings").pipe(
        Effect.flatMap(service.review),
      ),
    workspace_save_shared_repo_settings: (args) =>
      decodeCommandInput(
        sharedRepoSettingsSaveInputSchema,
        args,
        "workspace_save_shared_repo_settings",
      ).pipe(Effect.flatMap(service.saveSettings)),
    workspace_set_shared_repo_settings_trust: (args) =>
      decodeCommandInput(
        sharedRepoSettingsTrustInputSchema,
        args,
        "workspace_set_shared_repo_settings_trust",
      ).pipe(
        Effect.flatMap(({ workspaceId, decision, expectedRepoPath }) =>
          service.setTrust({ scope: { workspaceId }, decision, expectedRepoPath }),
        ),
      ),
    workflow_repository_save: (args) =>
      decodeCommandInput(
        workflowLibraryInputSchemas.workflow_repository_save,
        args,
        "workflow_repository_save",
      ).pipe(Effect.flatMap(service.saveWorkflow)),
    workflow_repository_versions: (args) =>
      decodeCommandInput(
        workflowLibraryInputSchemas.workflow_repository_versions,
        args,
        "workflow_repository_versions",
      ).pipe(Effect.flatMap(service.workflowVersionRevisions)),
    workflow_repository_remove: (args) =>
      decodeCommandInput(
        workflowLibraryInputSchemas.workflow_repository_remove,
        args,
        "workflow_repository_remove",
      ).pipe(Effect.flatMap(service.removeWorkflow)),
  }) satisfies HostCommandHandlerDefinitions;
