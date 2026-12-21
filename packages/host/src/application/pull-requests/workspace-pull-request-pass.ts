import type { GitProviderId, GitTargetBranch, PullRequest } from "@openducktor/contracts";
import { Effect } from "effect";
import { checkoutBranch } from "../../domain/task/task-branch-policy";
import type { HostError } from "../../effect/host-errors";
import type { GitProviderRepositoryError } from "../../ports/git-provider-errors";
import type { ProviderPullRequest, PullRequestProviderPort } from "../../ports/git-provider-port";
import type { GitProviderWorkspace } from "../../ports/git-provider-workspace";
import type { GitProviderResolver } from "../git/git-provider-resolver";
import { gitProviderWorkspaceOf } from "../git/git-provider-workspace";
import { type RepoSettingsRead, requireShared } from "../workspaces/shared-repo-settings-reads";
import { DEFAULT_TARGET_SETTINGS } from "../workspaces/shared-setting-needs";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-model";

/** The open pull requests of a repository, by source branch and by URL. */
type OpenPullRequestIndex = {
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
  /** The default target of the repository, read once. Null when the settings cannot give it. */
  defaultTarget: Effect.Effect<GitTargetBranch | null>;
  /**
   * Reads one linked pull request from the provider, once in the pass for each URL. Null for a
   * link of another provider, or when the number now belongs to another repository.
   */
  refreshLinked(
    linked: PullRequest,
  ): Effect.Effect<ProviderPullRequest | null, HostError | GitProviderRepositoryError>;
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
    const defaultTarget = yield* Effect.cached(
      requireShared(repoSettings, DEFAULT_TARGET_SETTINGS).pipe(
        Effect.map(({ defaultTargetBranch }): GitTargetBranch | null => defaultTargetBranch),
        Effect.orElseSucceed(() => null),
      ),
    );
    const providerId = provider.getDescriptor().id;
    const pass: WorkspacePullRequestPass = {
      workspaceId,
      repoSettings,
      repoConfig,
      providerId,
      pullRequests,
      openPullRequests,
      defaultTarget,
      refreshLinked: createLinkedPullRequestReader(pullRequests, providerId, repoConfig),
    };
    return { ran: true, pass } satisfies WorkspacePullRequestPassOpening;
  });

/**
 * The one open pull request of a branch. Undefined for a branch that is its own target, and for a
 * branch whose target is unknown.
 */
export const findBranchPullRequest = (
  pass: WorkspacePullRequestPass,
  branch: string,
  ownTarget: GitTargetBranch | null,
) =>
  Effect.gen(function* () {
    const target = ownTarget ?? (yield* pass.defaultTarget);
    if (!target || checkoutBranch(target) === branch) return undefined;
    return (yield* pass.openPullRequests).forBranch(branch);
  });

const createLinkedPullRequestReader = (
  pullRequests: PullRequestProviderPort,
  providerId: GitProviderId,
  repoConfig: GitProviderWorkspace,
): WorkspacePullRequestPass["refreshLinked"] => {
  const reads = new Map<string, ProviderPullRequest | null>();
  return (linked) =>
    Effect.gen(function* () {
      if (linked.providerId !== providerId) return null;
      const known = reads.get(linked.url);
      if (known !== undefined) return known;
      const read = yield* pullRequests.refresh({ repoConfig, linkedPullRequest: linked });
      const own = read.record.url === linked.url ? read : null;
      reads.set(linked.url, own);
      return own;
    });
};

const indexOpenPullRequests = (
  pullRequests: readonly ProviderPullRequest[],
): OpenPullRequestIndex => {
  // Null marks a branch with more than one open pull request.
  const byBranch = new Map<string, ProviderPullRequest | null>();
  const byUrl = new Map<string, ProviderPullRequest>();
  for (const pullRequest of pullRequests) {
    const { sourceBranch } = pullRequest;
    byBranch.set(sourceBranch, byBranch.has(sourceBranch) ? null : pullRequest);
    byUrl.set(pullRequest.record.url, pullRequest);
  }
  return {
    forBranch: (branch) => byBranch.get(branch) ?? undefined,
    byUrl: (url) => byUrl.get(url),
  };
};
