import type { GitProviderId, GitTargetBranch, PullRequest } from "@openducktor/contracts";
import { Effect, Exit, type Scope } from "effect";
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
  /**
   * Starts to read the open pull requests, and stops an unfinished read when the scope closes. The
   * returned function never waits. It gives the open pull request of a link when the read is done
   * and the row passes the identity checks of a single read, else undefined.
   */
  readOpenAhead: Effect.Effect<
    (linked: PullRequest) => Effect.Effect<ProviderPullRequest | undefined>,
    never,
    Scope.Scope
  >;
};

type PassRead<Value> = Effect.Effect<Value, HostError | GitProviderRepositoryError>;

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
    const providerId = provider.getDescriptor().id;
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
      readOpenAhead: Effect.acquireRelease(Effect.forkDetach(openPullRequests), (read) =>
        // The caller can hold a gate, so it does not wait until the read stops.
        Effect.sync(() => read.interruptUnsafe()),
      ).pipe(
        Effect.map(
          (read) => (linked) =>
            Effect.gen(function* () {
              const exit = read.pollUnsafe();
              const listed =
                exit && Exit.isSuccess(exit) ? exit.value.byUrl(linked.url) : undefined;
              if (!listed) return undefined;
              // A single read reports the reason, so a row that fails the checks is only not used.
              const checks = pullRequests.requireListedLink({ linkedPullRequest: linked, listed });
              return (yield* Effect.result(checks))._tag === "Success" ? listed : undefined;
            }),
        ),
      ),
    };
    return { ran: true, pass } satisfies WorkspacePullRequestPassOpening;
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
