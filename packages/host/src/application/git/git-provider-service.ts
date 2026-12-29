import type {
  GitProviderId,
  GitProviderRepository,
  RepositoryGitProviderContext,
  WorkspaceRef,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type {
  GitProviderRepositoryError,
  GitProviderResolutionError,
} from "../../ports/git-provider-errors";
import type { WorkspaceSettingsError } from "../workspaces/workspace-settings-service";
import { requireCheckout } from "../../domain/workspace-checkout";
import type { GitProviderResolver } from "./git-provider-resolver";
import { readGitProviderScope, type ProviderSettings } from "./git-provider-workspace";

type GitProviderServiceError =
  | GitProviderRepositoryError
  | GitProviderResolutionError
  | HostError
  | WorkspaceSettingsError;

export type GitProviderService = {
  detectRepository(
    input: WorkspaceRef & {
      providerId: GitProviderId;
    },
  ): Effect.Effect<GitProviderRepository, GitProviderServiceError>;
  getContext(
    workspace: WorkspaceRef,
  ): Effect.Effect<RepositoryGitProviderContext, GitProviderServiceError>;
};

export const createGitProviderService = ({
  resolver,
  workspaceSettingsService,
}: {
  resolver: GitProviderResolver;
  workspaceSettingsService: ProviderSettings;
}): GitProviderService => ({
  detectRepository(input) {
    return Effect.gen(function* () {
      const repoConfig = yield* workspaceSettingsService.getLocalRepoConfig(input);
      const { repoPath } = yield* requireCheckout(repoConfig);
      const provider = yield* resolver.resolve({
        git: { provider: { id: input.providerId, enabled: true, autoDetected: false } },
      });
      return yield* provider.repository().detectRepository(repoPath);
    });
  },
  getContext(input) {
    return Effect.gen(function* () {
      const repoConfig = yield* readGitProviderScope(workspaceSettingsService, input);
      const config = repoConfig.git.provider;
      if (!config) {
        return null;
      }
      const provider = yield* resolver.resolveConfigured(repoConfig);
      const health = yield* provider.health().getStatus(repoConfig);
      return {
        descriptor: provider.getDescriptor(),
        config,
        health,
      };
    });
  },
});
