import { checkProviderMapping } from "../provider-health";
import {
  GITHUB_PROVIDER_DESCRIPTOR,
  type GitProviderHealth,
  type GithubGitProviderRepository,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { errorMessage } from "../../../effect/host-errors";
import type {
  GitProviderHealthPort,
  GitProviderRepositoryPort,
} from "../../../ports/git-provider-port";
import { unavailableProviderHealth } from "../provider-health";
import type { GithubCli } from "./cli";
import type { GitProviderReadScope } from "../../../ports/git-provider-workspace";

const GITHUB_PROVIDER_ID = GITHUB_PROVIDER_DESCRIPTOR.id;

export const createGithubProviderHealthPort = ({
  githubCli,
  repositoryPort,
}: {
  githubCli: GithubCli;
  repositoryPort: GitProviderRepositoryPort<GithubGitProviderRepository>;
}): GitProviderHealthPort => ({
  getStatus: (repoConfig: GitProviderReadScope) =>
    Effect.gen(function* () {
      const provider = repoConfig.git.provider;
      if (provider?.id !== GITHUB_PROVIDER_ID || !provider.enabled) {
        return unavailableProviderHealth(
          GITHUB_PROVIDER_ID,
          "GitHub provider is not enabled for this repository.",
          { enabled: false },
        );
      }

      const commandResult = yield* Effect.result(githubCli.resolve());
      if (commandResult._tag === "Failure") {
        return unavailableProviderHealth(GITHUB_PROVIDER_ID, errorMessage(commandResult.failure));
      }
      const command = commandResult.success;
      const versionResult = yield* Effect.result(command.readVersion());
      if (versionResult._tag === "Failure" || versionResult.success === null) {
        const reason =
          versionResult._tag === "Failure"
            ? `Failed to read GitHub CLI version: ${errorMessage(versionResult.failure)}`
            : "Failed to read GitHub CLI version.";
        return unavailableProviderHealth(GITHUB_PROVIDER_ID, reason, {
          executablePath: command.executablePath,
        });
      }
      const version = versionResult.success;
      if (!provider.repository) {
        return unavailableProviderHealth(
          GITHUB_PROVIDER_ID,
          "GitHub repository coordinates are missing.",
          { executablePath: command.executablePath, version },
        );
      }
      const repositoryResult = yield* Effect.result(repositoryPort.getRepository(repoConfig));
      if (repositoryResult._tag === "Failure") {
        return unavailableProviderHealth(
          GITHUB_PROVIDER_ID,
          errorMessage(repositoryResult.failure),
          { executablePath: command.executablePath, version, repositoryMappingValid: false },
        );
      }
      const authResult = yield* Effect.result(command.getAuth(repositoryResult.success.host));
      if (authResult._tag === "Failure") {
        return unavailableProviderHealth(
          GITHUB_PROVIDER_ID,
          `Failed to check GitHub authentication: ${errorMessage(authResult.failure)}`,
          { executablePath: command.executablePath, version },
        );
      }
      if (!authResult.success.authenticated) {
        return unavailableProviderHealth(GITHUB_PROVIDER_ID, authResult.success.reason, {
          executablePath: command.executablePath,
          version,
        });
      }
      const account = authResult.success.account;
      const mappingResult = yield* checkProviderMapping(repositoryPort, repoConfig);
      if (mappingResult?._tag === "Failure") {
        const mappingError = mappingResult.failure;
        if (mappingError._tag !== "GitProviderRepositoryError") {
          return yield* Effect.fail(mappingError);
        }
        return unavailableProviderHealth(GITHUB_PROVIDER_ID, mappingError.message, {
          executablePath: command.executablePath,
          version,
          authenticated: true,
          account,
          repositoryMappingValid: false,
        });
      }
      return {
        providerId: GITHUB_PROVIDER_ID,
        enabled: true,
        available: true,
        executablePath: command.executablePath,
        version,
        authenticated: true,
        account,
        repositoryMappingValid: mappingResult === null ? null : true,
      } satisfies GitProviderHealth;
    }),
});
