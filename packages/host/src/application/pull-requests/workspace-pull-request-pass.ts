import type { GitProviderId } from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { GitProviderRepositoryError } from "../../ports/git-provider-errors";
import type { ProviderPullRequest, PullRequestProviderPort } from "../../ports/git-provider-port";
import type { GitProviderWorkspace } from "../../ports/git-provider-workspace";
import type { GitProviderResolver } from "../git/git-provider-resolver";
import { gitProviderWorkspaceOf } from "../git/git-provider-workspace";
import type { RepoSettingsRead } from "../workspaces/shared-repo-settings-reads";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-model";

/** The open pull requests of a repository, by source branch and by URL. */
export type OpenPullRequestIndex = {
  /** The one open pull request of the branch. Undefined for none, and for more than one. */
  forBranch(branch: string): ProviderPullRequest | undefined;
  byUrl(url: string): ProviderPullRequest | undefined;
};

/** The provider state of one pull request sync of a workspace, shared by tasks and sessions. */
export type WorkspacePullRequestPass = {
  workspaceId: string;
  repoSettings: RepoSettingsRead;
  repoConfig: GitProviderWorkspace;
  providerId: GitProviderId;
  pullRequests: PullRequestProviderPort;
  /** Reads the open pull requests at most once in the pass, at the first use. */
  openPullRequests: Effect.Effect<OpenPullRequestIndex, HostError | GitProviderRepositoryError>;
};

export type WorkspacePullRequestPassOpening =
  | { ran: true; pass: WorkspacePullRequestPass }
  | { ran: false; reason: "not_configured" | "disabled"; message: string };

export type WorkspacePullRequestPassDependencies = {
  gitProviderResolver: Pick<GitProviderResolver, "resolve">;
  workspaceSettingsService: Pick<WorkspaceSettingsService, "readRepoSettings">;
};

/**
 * Reads the settings and resolves the provider of one workspace. A provider that is not configured
 * or is disabled skips the sync. Each other failure fails it.
 */
export const openWorkspacePullRequestPass = (
  { gitProviderResolver, workspaceSettingsService }: WorkspacePullRequestPassDependencies,
  workspaceId: string,
) =>
  Effect.gen(function* () {
    const repoSettings = yield* workspaceSettingsService.readRepoSettings(workspaceId);
    const providerResult = yield* Effect.result(gitProviderResolver.resolve(repoSettings.local));
    if (providerResult._tag === "Failure") {
      const { failure } = providerResult;
      if (failure.reason === "not_configured" || failure.reason === "disabled") {
        return {
          ran: false,
          reason: failure.reason,
          message: `${failure.message} Open Git provider settings to configure or enable the provider.`,
        } satisfies WorkspacePullRequestPassOpening;
      }
      return yield* Effect.fail(failure);
    }
    const provider = providerResult.success;
    const repoConfig = yield* gitProviderWorkspaceOf(repoSettings.local);
    const pullRequests = yield* provider.pullRequests();
    const openPullRequests = yield* Effect.cached(
      Effect.suspend(() => pullRequests.listOpen({ repoConfig })).pipe(
        Effect.map(indexOpenPullRequests),
      ),
    );
    const pass: WorkspacePullRequestPass = {
      workspaceId,
      repoSettings,
      repoConfig,
      providerId: provider.getDescriptor().id,
      pullRequests,
      openPullRequests,
    };
    return { ran: true, pass } satisfies WorkspacePullRequestPassOpening;
  });

export const indexOpenPullRequests = (
  pullRequests: readonly ProviderPullRequest[],
): OpenPullRequestIndex => {
  const byBranch = new Map<string, ProviderPullRequest[]>();
  const byUrl = new Map<string, ProviderPullRequest>();
  for (const pullRequest of pullRequests) {
    byBranch.set(pullRequest.sourceBranch, [
      ...(byBranch.get(pullRequest.sourceBranch) ?? []),
      pullRequest,
    ]);
    byUrl.set(pullRequest.record.url, pullRequest);
  }
  return {
    forBranch: (branch) => {
      const matches = byBranch.get(branch);
      return matches?.length === 1 ? matches[0] : undefined;
    },
    byUrl: (url) => byUrl.get(url),
  };
};
