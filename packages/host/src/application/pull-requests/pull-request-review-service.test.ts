import {
  gitProviderTestDouble,
  pullRequestProviderTestDouble,
} from "../../test-support/pull-request-sync-test-doubles";
import { emptyArtifactSummary } from "@openducktor/workflows/test-support";
import { describe, expect, mock, test } from "bun:test";
import {
  type GitProviderId,
  type GitProviderDescriptor,
  type PullRequest,
  type PullRequestReviewContext,
  type RepoConfig,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { GitProviderCapabilityError } from "../../ports/git-provider-errors";
import type { GitProviderPort } from "../../ports/git-provider-port";
import type { PullRequestReviewProviderPort } from "../../ports/pull-request-review-provider-port";
import type { TaskReader } from "../../ports/task-repository-ports";
import { savedRepoSettingsReads } from "../../test-support/repo-settings-test-doubles";
import { createGitProviderResolver } from "../git/git-provider-resolver";
import { createPullRequestReviewService } from "./pull-request-review-service";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { taskCardFixture } from "../../test-support/task-card-fixture";

const makeRepoConfig = (providerId: GitProviderId): RepoConfig =>
  repoConfigFixture({
    git: {
      provider: { id: providerId, enabled: true },
    },
  });

const makePullRequest = (providerId: GitProviderId): PullRequest => ({
  providerId,
  number: 42,
  url: `https://example.com/${providerId}/pull/42`,
  state: "open",
  createdAt: "2026-07-10T08:00:00.000Z",
  updatedAt: "2026-07-10T08:00:00.000Z",
});

const makeTask = (pullRequest: PullRequest | undefined) =>
  taskCardFixture({
    artifactSummary: emptyArtifactSummary(),
    id: "task-1",
    title: "Task",
    status: "in_progress",
    issueType: "task",
    pullRequest,
    createdAt: "2026-07-10T08:00:00.000Z",
    updatedAt: "2026-07-10T08:00:00.000Z",
  });

const makeLoadedContext = (providerId: GitProviderId): PullRequestReviewContext => ({
  status: "loaded",
  providerId,
  pullRequest: {
    providerId,
    number: 42,
    title: "Task pull request",
    url: `https://example.com/${providerId}/pull/42`,
    state: "open",
  },
  aggregateStatus: "success",
  checks: [],
  comments: [
    {
      id: "review-1",
      author: "reviewer",
      authorAvatarUrl: null,
      body: "",
      patch: null,
      suggestionPatches: [],
      suggestionWarning: null,
      url: null,
      createdAt: "2026-07-10T08:00:00.000Z",
      updatedAt: null,
      path: null,
      line: null,
      threadId: null,
      isResolved: null,
      source: "review",
      reviewOutcome: "approved",
    },
  ],
  reviewThreads: { openCount: 0 },
  refreshedAt: "2026-07-10T08:00:00.000Z",
});

const makeProvider = (
  providerId: GitProviderId,
  readContext: PullRequestReviewProviderPort["readContext"],
  { supportsReview = true }: { supportsReview?: boolean } = {},
): GitProviderPort => {
  const providerDescriptor: GitProviderDescriptor = {
    id: providerId,
    label: providerId,
    description: `${providerId} provider`,
    capabilities: {
      supportsPullRequests: true,
      supportsPullRequestReview: supportsReview,
    },
  };
  return {
    ...gitProviderTestDouble(pullRequestProviderTestDouble({ providerId })),
    getDescriptor: () => providerDescriptor,
    pullRequestReview: () =>
      supportsReview
        ? Effect.succeed({ providerId, readContext })
        : Effect.fail(
            new GitProviderCapabilityError({
              providerId,
              capability: "pull_request_review",
              message: `Provider '${providerId}' does not support Pull Request review.`,
            }),
          ),
    issues: () =>
      Effect.fail(
        new GitProviderCapabilityError({
          providerId,
          capability: "issues",
          message: "Issue import is not supported.",
        }),
      ),
  };
};

const makeService = ({
  configuredProviderId,
  pullRequest,
  providers,
}: {
  configuredProviderId: GitProviderId;
  pullRequest?: PullRequest;
  providers: GitProviderPort[];
}) => {
  const taskReader: Pick<TaskReader, "getTask"> = {
    getTask: () => Effect.succeed(makeTask(pullRequest)),
  };
  const workspaceSettingsService = savedRepoSettingsReads(makeRepoConfig(configuredProviderId));
  return createPullRequestReviewService({
    resolver: Effect.runSync(createGitProviderResolver(providers)),
    taskReader,
    workspaceSettingsService,
  });
};

describe("createPullRequestReviewService", () => {
  test("selects the provider that owns the linked pull request", async () => {
    const githubReadContext = mock(() => Effect.succeed(makeLoadedContext("github")));
    const gitlabReadContext = mock(() => Effect.succeed(makeLoadedContext("gitlab")));
    const service = makeService({
      configuredProviderId: "gitlab",
      pullRequest: makePullRequest("gitlab"),
      providers: [
        makeProvider("github", githubReadContext),
        makeProvider("gitlab", gitlabReadContext),
      ],
    });

    const context = await Effect.runPromise(
      service.getContext({ workspaceId: "repo", taskId: "task-1" }),
    );

    expect(context).toEqual(makeLoadedContext("gitlab"));
    expect(gitlabReadContext).toHaveBeenCalledWith(
      expect.objectContaining({
        repoConfig: expect.objectContaining({ workspaceId: "repo", repoPath: null }),
      }),
    );
    expect(githubReadContext).not.toHaveBeenCalled();
  });

  test("does not fall back to another provider for an unsupported linked pull request", async () => {
    const githubReadContext = mock(() => Effect.succeed(makeLoadedContext("github")));
    const service = makeService({
      configuredProviderId: "gitlab",
      pullRequest: makePullRequest("gitlab"),
      providers: [makeProvider("github", githubReadContext)],
    });

    const context = await Effect.runPromise(
      service.getContext({ workspaceId: "repo", taskId: "task-1" }),
    );

    expect(context).toEqual({
      status: "unavailable",
      providerId: "gitlab",
      reason: "Git provider 'gitlab' has no registered implementation.",
    });
    expect(githubReadContext).not.toHaveBeenCalled();
  });

  test("reports the configured provider when its implementation is not registered", async () => {
    const githubReadContext = mock(() => Effect.succeed(makeLoadedContext("github")));
    const service = makeService({
      configuredProviderId: "gitlab",
      pullRequest: makePullRequest("github"),
      providers: [makeProvider("github", githubReadContext)],
    });

    const context = await Effect.runPromise(
      service.getContext({ workspaceId: "repo", taskId: "task-1" }),
    );

    expect(context).toEqual({
      status: "unavailable",
      providerId: "github",
      reason: "Git provider 'gitlab' has no registered implementation.",
    });
    expect(githubReadContext).not.toHaveBeenCalled();
  });

  test("does not use a configured provider for another provider's pull request", async () => {
    const githubReadContext = mock(() => Effect.succeed(makeLoadedContext("github")));
    const gitlabReadContext = mock(() => Effect.succeed(makeLoadedContext("gitlab")));
    const service = makeService({
      configuredProviderId: "github",
      pullRequest: makePullRequest("gitlab"),
      providers: [
        makeProvider("github", githubReadContext),
        makeProvider("gitlab", gitlabReadContext),
      ],
    });

    const context = await Effect.runPromise(
      service.getContext({ workspaceId: "repo", taskId: "task-1" }),
    );

    expect(context).toEqual({
      status: "unavailable",
      providerId: "gitlab",
      reason: "Pull request review provider 'gitlab' is not supported.",
    });
    expect(githubReadContext).not.toHaveBeenCalled();
    expect(gitlabReadContext).not.toHaveBeenCalled();
  });

  test("does not invoke any provider for an unlinked task", async () => {
    const githubReadContext = mock(() => Effect.succeed(makeLoadedContext("github")));
    const service = makeService({
      configuredProviderId: "github",
      providers: [makeProvider("github", githubReadContext)],
    });

    const context = await Effect.runPromise(
      service.getContext({ workspaceId: "repo", taskId: "task-1" }),
    );

    expect(context).toEqual({
      status: "no_pull_request",
      providerId: "unknown",
      reason: "Task task-1 has no linked pull request.",
    });
    expect(githubReadContext).not.toHaveBeenCalled();
  });

  test("does not read review context when the provider does not support review", async () => {
    const readContext = mock(() => Effect.succeed(makeLoadedContext("github")));
    const service = makeService({
      configuredProviderId: "github",
      pullRequest: makePullRequest("github"),
      providers: [makeProvider("github", readContext, { supportsReview: false })],
    });

    const context = await Effect.runPromise(
      service.getContext({ workspaceId: "repo", taskId: "task-1" }),
    );

    expect(context).toEqual({
      status: "unavailable",
      providerId: "github",
      reason: "Provider 'github' does not support Pull Request review.",
    });
    expect(readContext).not.toHaveBeenCalled();
  });
});
