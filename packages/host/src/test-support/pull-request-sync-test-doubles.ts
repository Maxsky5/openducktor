import { runnerSyncFailure } from "../application/tasks/sync/runner-sync-failure";
import { TEST_RUNNER_ID } from "./runner-id";
import type { PullRequestSync } from "../application/tasks/sync/pull-request-sync-target";
import type { RunOnCheckout } from "../application/tasks/sync/task-sync-targets";
import {
  GITHUB_PROVIDER_DESCRIPTOR,
  type SessionPullRequestMergeAction,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  openWorkspacePullRequestPass,
  type WorkspacePullRequestPass,
} from "../application/pull-requests/workspace-pull-request-pass";
import type { CreateTaskSyncServiceInput } from "../application/tasks/sync/task-sync-service";
import { createDefaultGlobalConfig } from "../config/global-config";
import type { GitProviderPort, PullRequestProviderPort } from "../ports/git-provider-port";
import { GitProviderResolutionError } from "../ports/git-provider-errors";
import { savedRepoSettingsReads } from "./repo-settings-test-doubles";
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

/** The sync of a workspace with one checkout, on the test runner. */
export const pullRequestSyncOf = (pass: WorkspacePullRequestPass): PullRequestSync => {
  const run: RunOnCheckout = (work) => work;
  return {
    workspaceId: pass.workspaceId,
    checkouts: new Map([[TEST_RUNNER_ID, { run, read: Effect.succeed(pass) }]]),
  };
};

/** The pass of a GitHub workspace with the settings of `repoConfig`. */
export const workspacePullRequestPassFixture = (
  pullRequests: PullRequestProviderPort = pullRequestProviderTestDouble(),
  repoConfig = repoConfigFixture(),
): PullRequestSync => {
  const opening = Effect.runSync(
    openWorkspacePullRequestPass(
      {
        gitProviderResolver: {
          resolve: () => Effect.succeed(gitProviderTestDouble(pullRequests)),
        },
        workspaceSettingsService: savedRepoSettingsReads(repoConfig),
      },
      repoConfig.workspaceId,
    ),
  );
  if (!opening.ran) throw new Error(opening.message);
  return pullRequestSyncOf(opening.pass);
};

/** Opens the pull request pass of the harness and runs the task step, as the task sync does. */
export const runTaskPullRequestSync = (
  service: Pick<CreateTaskSyncServiceInput, "openPullRequestPass"> &
    Pick<CreateTaskSyncServiceInput["taskService"], "repoPullRequestSyncDetailed">,
  workspace: { workspaceId: string },
) =>
  service
    .openPullRequestPass(workspace.workspaceId)
    .pipe(
      Effect.flatMap((opening) =>
        opening.ran
          ? service.repoPullRequestSyncDetailed(opening.pass)
          : Effect.die(opening.message),
      ),
    );

export const syncTasks = (...args: Parameters<typeof runTaskPullRequestSync>) =>
  runTaskPullRequestSync(...args).pipe(
    Effect.flatMap((result) => {
      const failure = runnerSyncFailure("repo_pull_request_sync", result.runnerFailures ?? []);
      return failure ? Effect.fail(failure) : Effect.void;
    }),
  );
/** The global settings with this merge action for sessions without their own choice. */
export const mergeActionSettingsConfig = (action: SessionPullRequestMergeAction = "keep") => {
  const config = createDefaultGlobalConfig();
  return {
    readGlobalConfig: () =>
      Effect.succeed({ ...config, git: { ...config.git, sessionPullRequestMergeAction: action } }),
  };
};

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
