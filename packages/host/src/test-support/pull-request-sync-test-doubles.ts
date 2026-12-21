import { GITHUB_PROVIDER_DESCRIPTOR } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  indexOpenPullRequests,
  type WorkspacePullRequestPass,
} from "../application/pull-requests/workspace-pull-request-pass";
import { localRepoSettingsRead } from "../application/workspaces/shared-repo-settings-reads";
import type { TaskService } from "../application/tasks/task-service";
import type { GitProviderPort, PullRequestProviderPort } from "../ports/git-provider-port";
import { GitProviderResolutionError } from "../ports/git-provider-errors";
import { repoConfigFixture } from "./repo-config-fixture";

const unexpected = (name: string) => (): Effect.Effect<never> =>
  Effect.die(`Unexpected pull request provider call: ${name}`);

/** A GitHub pull request port without open pull requests. Each other call fails the test. */
export const pullRequestProviderTestDouble = (
  overrides: Partial<PullRequestProviderPort> = {},
): PullRequestProviderPort => ({
  providerId: GITHUB_PROVIDER_DESCRIPTOR.id,
  listOpen: () => Effect.succeed([]),
  findOpenForSourceBranch: unexpected("findOpenForSourceBranch"),
  findLatestMergedForSourceBranch: unexpected("findLatestMergedForSourceBranch"),
  getByNumber: unexpected("getByNumber"),
  refresh: unexpected("refresh"),
  resolvePublishRemote: unexpected("resolvePublishRemote"),
  upsert: unexpected("upsert"),
  search: unexpected("search"),
  ...overrides,
});

/** A GitHub provider with only the pull request port. */
export const gitProviderTestDouble = (pullRequests: PullRequestProviderPort): GitProviderPort => ({
  getDescriptor: () => GITHUB_PROVIDER_DESCRIPTOR,
  repository: () => {
    throw new Error("Unexpected Git provider repository call.");
  },
  health: () => {
    throw new Error("Unexpected Git provider health call.");
  },
  pullRequests: () => Effect.succeed(pullRequests),
  pullRequestReview: unexpected("pullRequestReview"),
  issues: unexpected("issues"),
});

/** The pass of a GitHub workspace with the settings of `repoConfigFixture`. */
export const workspacePullRequestPassFixture = (
  pullRequests: PullRequestProviderPort = pullRequestProviderTestDouble(),
  repoConfig = repoConfigFixture(),
): WorkspacePullRequestPass => ({
  workspaceId: repoConfig.workspaceId,
  repoSettings: localRepoSettingsRead(repoConfig),
  repoConfig: { workspaceId: repoConfig.workspaceId, git: repoConfig.git, repoPath: "/repo" },
  providerId: GITHUB_PROVIDER_DESCRIPTOR.id,
  pullRequests,
  // The pass reads the list once, at the first use.
  openPullRequests: Effect.runSync(
    Effect.cached(
      Effect.suspend(() =>
        pullRequests.listOpen({
          repoConfig: {
            workspaceId: repoConfig.workspaceId,
            git: repoConfig.git,
            repoPath: "/repo",
          },
        }),
      ).pipe(Effect.map(indexOpenPullRequests)),
    ),
  ),
});

/** Opens the pull request pass of a workspace and runs the task step, as the task sync does. */
export const runTaskPullRequestSync = (
  service: Pick<TaskService, "openPullRequestPass" | "repoPullRequestSyncDetailed">,
  workspace: { workspaceId: string },
) =>
  service.openPullRequestPass({ workspaceId: workspace.workspaceId }).pipe(
    Effect.flatMap((opening) =>
      opening.ran
        ? service.repoPullRequestSyncDetailed({
            workspaceId: workspace.workspaceId,
            pass: opening.pass,
          })
        : Effect.die(opening.message),
    ),
  );

/** A resolver of a workspace without a Git provider. */
export const unconfiguredGitProviderResolver = {
  resolve: () =>
    Effect.fail(
      new GitProviderResolutionError({
        reason: "not_configured",
        message: "No Git provider is configured for this repository.",
      }),
    ),
};
