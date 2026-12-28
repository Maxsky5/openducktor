import {
  AZURE_DEVOPS_PROVIDER_DESCRIPTOR,
  type AzureDevOpsRepository,
  type GitProviderHealth,
} from "@openducktor/contracts";
import { isAzureDevOpsRepository } from "@openducktor/core";
import { Effect } from "effect";
import { errorMessage } from "../../../effect/host-errors";
import type { AzureDevOpsConnectionPort } from "../../../ports/azure-devops-connection-port";
import type {
  GitProviderHealthPort,
  GitProviderRepositoryPort,
} from "../../../ports/git-provider-port";
import { checkProviderMapping, unavailableProviderHealth } from "../provider-health";
import { parseAzureRepository } from "./models";
import type { AzureDevOpsRestClient } from "./rest-client";
import type { GitProviderReadScope } from "../../../ports/git-provider-workspace";

const PROVIDER_ID = AZURE_DEVOPS_PROVIDER_DESCRIPTOR.id;

export const createAzureDevOpsHealthPort = ({
  client,
  connection,
  repositoryPort,
}: {
  client: AzureDevOpsRestClient;
  connection: Pick<AzureDevOpsConnectionPort, "getState">;
  repositoryPort: GitProviderRepositoryPort<AzureDevOpsRepository>;
}): GitProviderHealthPort => ({
  getStatus(repoConfig: GitProviderReadScope) {
    return Effect.gen(function* () {
      const provider = repoConfig.git.provider;
      if (provider?.id !== PROVIDER_ID || !provider.enabled) {
        return unhealthy("Azure DevOps is not enabled for this repository.", false);
      }
      if (!provider.repository || !isAzureDevOpsRepository(provider.repository)) {
        return unhealthy(
          "Complete the Azure DevOps service address, organization or collection, project, and repository.",
        );
      }
      const repository = provider.repository;
      const stateResult = yield* Effect.result(connection.getState(repoConfig, repository));
      if (stateResult._tag === "Failure") {
        return unhealthy(errorMessage(stateResult.failure));
      }
      const state = stateResult.success;
      if (state.status === "disconnected") {
        return unhealthy(
          repository.deployment === "services"
            ? "Sign in with a work or school account, or add a personal access token for this Azure DevOps organization."
            : "Add an Azure DevOps Server personal access token.",
        );
      }
      if (state.status === "pending") {
        return unhealthy(`Finish Microsoft Entra sign-in at ${state.deviceCode.verificationUri}.`);
      }
      if (state.status === "error") {
        return unhealthy(state.reason);
      }
      const resolved = yield* Effect.result(
        client.request(repoConfig, repository, {
          operation: "check repository access",
          path: `git/repositories/${encodeURIComponent(repository.name)}`,
        }),
      );
      if (resolved._tag === "Failure") {
        const reason = errorMessage(resolved.failure);
        const credentialRejected =
          resolved.failure._tag === "HostOperationError" &&
          resolved.failure.details !== undefined &&
          "status" in resolved.failure.details &&
          resolved.failure.details.status === 401;
        return unhealthy(reason, true, !credentialRejected, state.account);
      }
      const parsedRepository = yield* Effect.result(
        Effect.try({
          try: () => parseAzureRepository(resolved.success.body, repository),
          catch: (cause) => cause,
        }),
      );
      if (parsedRepository._tag === "Failure") {
        return unhealthy(errorMessage(parsedRepository.failure), true, true, state.account);
      }
      const mapping = yield* checkProviderMapping(repositoryPort, repoConfig);
      if (mapping?._tag === "Failure") {
        return unhealthy(errorMessage(mapping.failure), true, true, state.account, false);
      }
      return {
        providerId: PROVIDER_ID,
        enabled: true,
        available: true,
        executablePath: null,
        version: null,
        authenticated: true,
        account: state.account,
        repositoryMappingValid: mapping === null ? null : true,
      } satisfies GitProviderHealth;
    });
  },
});

const unhealthy = (
  reason: string,
  enabled = true,
  authenticated = false,
  account: string | null = null,
  repositoryMappingValid: boolean | null = null,
): GitProviderHealth =>
  unavailableProviderHealth(PROVIDER_ID, reason, {
    enabled,
    authenticated,
    account,
    repositoryMappingValid,
  });
