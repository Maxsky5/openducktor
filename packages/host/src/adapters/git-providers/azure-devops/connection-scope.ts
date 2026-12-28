import type { AzureDevOpsRepository } from "@openducktor/contracts";
import { azureDevOpsRepositoryKey } from "@openducktor/core";
import { Effect } from "effect";
import { type HostError, HostValidationError } from "../../../effect/host-errors";
import type {
  GitProviderWorkspace,
  GitProviderReadScope,
} from "../../../ports/git-provider-workspace";
import type { AzureDevOpsCredentialIndex } from "./credential-index";
import type { AzureDevOpsProtectedStorage } from "./protected-storage";

/** The folders of the online checkouts of a workspace. */
export type ReadOnlineFolders = (
  workspaceId: string,
) => Effect.Effect<readonly string[], HostError>;

export const connectionScope = (
  repoConfig: Pick<GitProviderWorkspace, "workspaceId" | "repoPath">,
  repository: AzureDevOpsRepository,
): string =>
  [repoConfig.workspaceId, repoConfig.repoPath, azureDevOpsRepositoryKey(repository)].join("\n");

/** True for each connection of one checkout folder, also of a repository that it used before. */
export const isFolderScope = (scope: string, workspaceId: string, repoPath: string) =>
  scope.startsWith([workspaceId, repoPath, ""].join("\n"));

/** The indexed connections of a workspace, and those of `repoPaths` that predate the index. */
export const savedCredentials = (
  credentialIndex: AzureDevOpsCredentialIndex,
  { workspaceId, git: { provider } }: Pick<GitProviderWorkspace, "workspaceId" | "git">,
  repoPaths: readonly string[],
) =>
  credentialIndex.list(workspaceId).pipe(
    Effect.map((indexed) => {
      const repository = provider?.id === "azure_devops" ? provider.repository : undefined;
      if (!repository || !("deployment" in repository)) return indexed;
      const older = [...new Set(repoPaths)]
        .map((repoPath) => connectionScope({ workspaceId, repoPath }, repository))
        .filter((scope) => !indexed.some((entry) => entry.scope === scope));
      return [...indexed, ...older.map((scope) => ({ scope, deployment: repository.deployment }))];
    }),
  );

type SavedConnections = {
  readonly credentialIndex: AzureDevOpsCredentialIndex;
  readonly protectedStorage: Pick<AzureDevOpsProtectedStorage, "readConnection">;
  readonly readOnlineFolders: ReadOnlineFolders;
};

/**
 * The connections that a read can use. A saved connection belongs to one checkout folder. A server
 * read has no checkout, so it finds the saved connections of the repository. Of several, only those
 * of the online checkouts count, because a connection can outlive its folder.
 */
export const readConnectionScopes = (
  { credentialIndex, protectedStorage, readOnlineFolders }: SavedConnections,
  workspace: GitProviderReadScope,
  repository: AzureDevOpsRepository,
): Effect.Effect<readonly string[], HostError> =>
  Effect.gen(function* () {
    if (workspace.repoPath !== null) return [connectionScope(workspace, repository)];
    const { workspaceId } = workspace;
    const suffix = `\n${azureDevOpsRepositoryKey(repository)}`;
    const scopes = (yield* credentialIndex.list(workspaceId))
      .filter(
        ({ scope, deployment }) => deployment === repository.deployment && scope.endsWith(suffix),
      )
      .map(({ scope }) => scope);
    if (scopes.length <= 1) return scopes;
    // A cancelled or failed sign-in leaves an index entry without a saved connection.
    const saved = yield* Effect.filter(scopes, (scope) =>
      protectedStorage.readConnection(scope).pipe(Effect.map((record) => record !== null)),
    );
    if (saved.length <= 1) return saved;
    const online = (yield* readOnlineFolders(workspaceId))
      .map((repoPath) => connectionScope({ workspaceId, repoPath }, repository))
      .filter((scope) => saved.includes(scope));
    if (online.length > 0) return online;
    return yield* new HostValidationError({
      field: "git.provider.connection",
      message:
        "Several Azure DevOps connections match this repository, and none belongs to an online checkout. Reconnect a runner of this repository, or connect an account in its Git settings.",
    });
  });

/** The connection of a read. Each checkout connection reads the same repository. */
export const readConnectionScope = (...read: Parameters<typeof readConnectionScopes>) =>
  readConnectionScopes(...read).pipe(Effect.map(([scope]) => scope));
