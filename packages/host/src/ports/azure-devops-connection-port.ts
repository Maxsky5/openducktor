import type {
  AzureDevOpsConnectionState,
  AzureDevOpsDeviceCode,
  AzureDevOpsRepository,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";
import type { GitProviderReadScope, GitProviderWorkspace } from "./git-provider-workspace";

type AzureDevOpsAuthorization = {
  headerValue: string;
  account: string | null;
};

export type AzureDevOpsConnectionPort = {
  getAuthorization(
    repoConfig: GitProviderReadScope,
    repository: AzureDevOpsRepository,
  ): Effect.Effect<AzureDevOpsAuthorization, HostError>;
  getState(
    repoConfig: GitProviderReadScope,
    repository: AzureDevOpsRepository,
  ): Effect.Effect<AzureDevOpsConnectionState, HostError>;
  replacePat(
    repoConfig: GitProviderWorkspace,
    repository: AzureDevOpsRepository,
    pat: string,
  ): Effect.Effect<void, HostError>;
  startCloudSignIn(
    repoConfig: GitProviderWorkspace,
    repository: AzureDevOpsRepository,
  ): Effect.Effect<AzureDevOpsDeviceCode, HostError>;
  cancelCloudSignIn(attemptId: string): Effect.Effect<void, HostError>;
  disconnect(
    repoConfig: GitProviderWorkspace,
    repository: AzureDevOpsRepository,
  ): Effect.Effect<void, HostError>;
  /** Removes each connection of the workspace. `repoPaths` finds those that predate the index. */
  removeWorkspaceCredentials(
    repoConfig: Pick<GitProviderWorkspace, "workspaceId" | "git">,
    repoPaths: readonly string[],
  ): Effect.Effect<void, HostError>;
  /**
   * Removes each connection that belongs to none of `folders`, the folders of every checkout of the
   * workspace. `leftFolder` finds a connection of that folder that predates the index.
   */
  removeUnusedCredentials(
    repoConfig: Pick<GitProviderWorkspace, "workspaceId" | "git">,
    folders: readonly string[],
    leftFolder?: string,
  ): Effect.Effect<void, HostError>;
  shutdown(): Effect.Effect<void>;
};
