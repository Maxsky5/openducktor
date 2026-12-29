import type { WorkspaceRef } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { AzureAreaPathsPort } from "../../ports/azure-area-paths-port";
import type { GitProviderResolver } from "./git-provider-resolver";
import { readGitProviderScope, type ProviderSettings } from "./git-provider-workspace";

export const createAzureAreaPathsService = ({
  resolver,
  areaPaths,
  workspaceSettingsService,
}: {
  resolver: GitProviderResolver;
  areaPaths: AzureAreaPathsPort;
  workspaceSettingsService: ProviderSettings;
}) => ({
  list(workspace: WorkspaceRef) {
    return Effect.gen(function* () {
      const repoConfig = yield* readGitProviderScope(workspaceSettingsService, workspace);
      const provider = yield* resolver.resolve(repoConfig);
      if (provider.getDescriptor().id !== "azure_devops") {
        return yield* new HostValidationError({
          field: "provider",
          message: "Choose Azure DevOps to list area paths.",
        });
      }
      return yield* areaPaths.list(repoConfig);
    });
  },
});
