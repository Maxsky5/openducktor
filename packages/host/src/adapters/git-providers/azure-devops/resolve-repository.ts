import type { AzureDevOpsRepository } from "@openducktor/contracts";
import { Effect } from "effect";
import { toHostValidationError } from "../../../effect/host-errors";
import type { GitProviderRepositoryPort } from "../../../ports/git-provider-port";
import type { GitProviderWorkspace } from "../../../ports/git-provider-workspace";
import { parseAzureRepository } from "./models";
import type { AzureDevOpsRestClient } from "./rest-client";

/** Reads the configured repository from Azure DevOps, with the IDs that its other requests need. */
export const resolveAzureRepository = ({
  client,
  repositoryPort,
  repoConfig,
  operation,
}: {
  client: AzureDevOpsRestClient;
  repositoryPort: GitProviderRepositoryPort<AzureDevOpsRepository>;
  repoConfig: GitProviderWorkspace;
  operation: string;
}) =>
  Effect.gen(function* () {
    const configured = yield* repositoryPort.getRepository(repoConfig);
    const response = yield* client.request(repoConfig, configured, {
      operation,
      path: `git/repositories/${encodeURIComponent(configured.name)}`,
    });
    return yield* Effect.try({
      try: () => parseAzureRepository(response.body, configured),
      catch: toHostValidationError,
    });
  });
