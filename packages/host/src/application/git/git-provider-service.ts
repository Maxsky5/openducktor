import type {
  GitProviderId,
  GitProviderRepository,
  RepoConfig,
  RepositoryGitProviderContext,
  WorkspaceRef,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type {
  GitProviderRepositoryError,
  GitProviderResolutionError,
} from "../../ports/git-provider-errors";
import type {
  WorkspaceSettingsError,
  WorkspaceSettingsService,
} from "../workspaces/workspace-settings-service";
import { requireCheckout } from "../../domain/workspace-checkout";
import type { GitProviderResolver } from "./git-provider-resolver";
import { gitProviderWorkspaceOf } from "./git-provider-workspace";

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
  workspaceSettingsService: Pick<WorkspaceSettingsService, "getLocalRepoConfig">;
}): GitProviderService => ({
  detectRepository(input) {
    return Effect.gen(function* () {
      const repoConfig = yield* workspaceSettingsService.getLocalRepoConfig(input);
      const { repoPath } = yield* requireCheckout(repoConfig);
      const provider = yield* resolver.resolve(detectionConfig(repoConfig, input.providerId));
      return yield* provider.repository().detectRepository(repoPath);
    });
  },
  getContext(input) {
    return Effect.gen(function* () {
      const localConfig = yield* workspaceSettingsService.getLocalRepoConfig(input);
      const config = localConfig.git.provider;
      if (!config) {
        return null;
      }
      const repoConfig = yield* gitProviderWorkspaceOf(localConfig);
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

const detectionConfig = <Config extends Pick<RepoConfig, "git">>(
  repoConfig: Config,
  providerId: GitProviderId,
): Config => {
  const configuredProvider = repoConfig.git.provider;
  const matchingProvider = configuredProvider?.id === providerId ? configuredProvider : undefined;
  return {
    ...repoConfig,
    git: {
      provider: {
        ...matchingProvider,
        id: providerId,
        enabled: true,
        autoDetected: matchingProvider?.autoDetected ?? false,
      },
    },
  };
};
