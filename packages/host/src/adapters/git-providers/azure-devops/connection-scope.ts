import type { AzureDevOpsRepository } from "@openducktor/contracts";
import { azureDevOpsRepositoryKey } from "@openducktor/core";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import type {
  GitProviderWorkspace,
  GitProviderReadScope,
} from "../../../ports/git-provider-workspace";
import type { AzureDevOpsCredentialIndex } from "./credential-index";
import type { AzureDevOpsProtectedStorage } from "./protected-storage";

export const connectionScope = (
  repoConfig: GitProviderWorkspace,
  repository: AzureDevOpsRepository,
): string =>
  [repoConfig.workspaceId, repoConfig.repoPath, azureDevOpsRepositoryKey(repository)].join("\n");

// Saved Azure connections include the checkout path. A server read must identify one exact repository scope.
export const readConnectionScope = (
  credentialIndex: AzureDevOpsCredentialIndex,
  protectedStorage: Pick<AzureDevOpsProtectedStorage, "readConnection">,
  workspace: GitProviderReadScope,
  repository: AzureDevOpsRepository,
) =>
  Effect.gen(function* () {
    if (workspace.repoPath !== null) return connectionScope(workspace, repository);
    const suffix = `\n${azureDevOpsRepositoryKey(repository)}`;
    const scopes = (yield* credentialIndex.list(workspace.workspaceId)).filter(
      ({ scope, deployment }) => deployment === repository.deployment && scope.endsWith(suffix),
    );
    if (scopes.length <= 1) return scopes[0]?.scope;
    // A cancelled or failed sign-in leaves an index entry without a saved connection.
    const saved = yield* Effect.filter(scopes, ({ scope }) =>
      protectedStorage.readConnection(scope).pipe(Effect.map((record) => record !== null)),
    );
    if (saved.length > 1)
      return yield* new HostValidationError({
        field: "git.provider.connection",
        message:
          "Several Azure DevOps connections match this repository. Select a checkout or disconnect unused accounts in Settings.",
      });
    return saved[0]?.scope;
  });
