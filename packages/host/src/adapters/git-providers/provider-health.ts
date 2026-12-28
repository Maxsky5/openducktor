import { Effect } from "effect";
import type { GitProviderRepositoryPort } from "../../ports/git-provider-port";
import type { GitProviderReadScope } from "../../ports/git-provider-workspace";
import type { GitProviderHealth, GitProviderId } from "@openducktor/contracts";

/** The health of a provider that is not available, with the reason to show. */
export const unavailableProviderHealth = (
  providerId: GitProviderId,
  reason: string,
  {
    enabled = true,
    authenticated = false,
    account = null,
    repositoryMappingValid = null,
    executablePath = null,
    version = null,
  }: {
    enabled?: boolean;
    authenticated?: boolean;
    account?: string | null;
    repositoryMappingValid?: boolean | null;
    executablePath?: string | null;
    version?: string | null;
  } = {},
): GitProviderHealth => ({
  providerId,
  enabled,
  available: false,
  reason,
  executablePath,
  version,
  authenticated,
  account,
  repositoryMappingValid,
});

/** A server-only health read checks provider access. Only a selected checkout can confirm the remote. */
export const checkProviderMapping = (
  repository: GitProviderRepositoryPort,
  workspace: GitProviderReadScope,
) =>
  workspace.repoPath === null
    ? Effect.succeed(null)
    : Effect.result(repository.getMapping(workspace));
