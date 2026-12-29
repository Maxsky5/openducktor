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
  /**
   * The one open pull request of a branch. Undefined for none or more than one, and for a branch
   * that is its own target. `ownTarget` null follows the default target of the repository, and
   * fails when a broken settings file hides that target.
   */
  findOpenForBranch(
    branch: string,
    ownTarget: GitTargetBranch | null,
  ): PassRead<ProviderPullRequest | undefined>;
  /**
   * Reads one linked pull request from the provider, once in the pass for each URL. Null for a
   * link of another provider, or when the number now belongs to another repository.
   */
  refreshLinked(linked: PullRequest): PassRead<ProviderPullRequest | null>;
  /**
   * The same as `refreshLinked` for a link that was open. It needs no request of its own while the
   * pull request stays open, because it first looks in the open pull requests of the pass.
   */
  refreshOpenLinked(linked: PullRequest): PassRead<ProviderPullRequest | null>;
};

type PassRead<Value> = Effect.Effect<Value, HostError | GitProviderRepositoryError>;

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
    const provider = yield* openPullRequestProvider(gitProviderResolver, repoSettings.local);
    if (!provider.ran) return provider;
    const repoConfig = yield* gitProviderWorkspaceOf(repoSettings.local);
    const pass = yield* createCheckoutPass({ workspaceId, repoSettings, repoConfig, ...provider });
    return { ran: true as const, pass };
  });

/** Resolves the provider of a sync, or the reason to skip it. */
export const openPullRequestProvider = (
  resolver: Pick<GitProviderResolver, "resolve">,
  repo: Parameters<GitProviderResolver["resolve"]>[0],
) =>
  Effect.gen(function* () {
    const providerResult = yield* Effect.result(resolver.resolve(repo));
    if (providerResult._tag === "Failure") {
      const { failure } = providerResult;
      if (failure.reason === "not_configured" || failure.reason === "disabled") {
        return {
          ran: false as const,
          reason: failure.reason,
          message: `${failure.message} Open Git provider settings to configure or enable the provider.`,
        };
      }
      return yield* Effect.fail(failure);
    }
    const provider = providerResult.success;
    const pullRequests = yield* provider.pullRequests();
    return { ran: true as const, pullRequests, providerId: provider.getDescriptor().id };
  });

export const createCheckoutPass = ({
  workspaceId,
  repoSettings,
  repoConfig,
  providerId,
  pullRequests,
}: Pick<
  WorkspacePullRequestPass,
  "workspaceId" | "repoSettings" | "repoConfig" | "providerId" | "pullRequests"
>) =>
  Effect.gen(function* () {
    // One list read and one settings read serve every session and task of the pass.
    const openPullRequests = yield* Effect.cached(
      Effect.suspend(() => pullRequests.listOpen({ repoConfig })).pipe(
        Effect.map(indexOpenPullRequests),
      ),
    );
    const defaultTarget = yield* Effect.cached(
      requireShared(repoSettings, DEFAULT_TARGET_SETTINGS).pipe(
        Effect.map(({ defaultTargetBranch }) => defaultTargetBranch),
      ),
    );
    const refreshLinked = createLinkedPullRequestReader(pullRequests, providerId, repoConfig);
    const pass: WorkspacePullRequestPass = {
      workspaceId,
      repoSettings,
      repoConfig,
      providerId,
      pullRequests,
      findOpenForBranch: (branch, ownTarget) =>
        Effect.gen(function* () {
          const target = ownTarget ?? (yield* defaultTarget);
          if (checkoutBranch(target) === branch) return undefined;
          return (yield* openPullRequests).forBranch(branch);
        }),
      refreshLinked,
      refreshOpenLinked: (linked) =>
        Effect.gen(function* () {
          if (linked.providerId !== providerId) return null;
          return (yield* openPullRequests).byUrl(linked.url) ?? (yield* refreshLinked(linked));
        }),
    };
    return pass;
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
