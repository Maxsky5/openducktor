import { describe, expect, test } from "bun:test";
import {
  type GitProviderDescriptor,
  type GitProviderId,
  type PullRequest,
  type PullRequestSearchItem,
  type PullRequestSearchQuery,
  type PullRequestsSearchResult,
} from "@openducktor/contracts";
import { emptyArtifactSummary } from "@openducktor/workflows/test-support";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { GitProviderCapabilityError } from "../../ports/git-provider-errors";
import type { GitProviderPort, PullRequestProviderPort } from "../../ports/git-provider-port";
import type { TaskReader } from "../../ports/task-repository-ports";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { taskCardFixture } from "../../test-support/task-card-fixture";
import { createGitProviderResolver } from "../git/git-provider-resolver";
import { createPullRequestSearchService } from "./pull-request-search-service";

const item = (number: number, url = `https://github.com/acme/app/pull/${number}`) =>
  ({ number, title: `Pull request ${number}`, url, state: "open" }) satisfies PullRequestSearchItem;

const recentItems = Array.from({ length: 20 }, (_value, index) => item(30 - index));

const linkedPullRequest = (overrides: Partial<PullRequest> = {}): PullRequest => ({
  providerId: "github",
  number: 5,
  url: "https://github.com/acme/app/pull/5",
  state: "open",
  createdAt: "2026-07-10T08:00:00.000Z",
  updatedAt: "2026-07-10T08:00:00.000Z",
  ...overrides,
});

const unexpected = () => Effect.die("Unexpected provider call");

const makeService = ({
  search,
  pullRequest,
  supportsPullRequests = true,
}: {
  search: (
    query: PullRequestSearchQuery,
  ) => Effect.Effect<PullRequestsSearchResult, HostOperationError>;
  pullRequest?: PullRequest;
  supportsPullRequests?: boolean;
}) => {
  const queries: PullRequestSearchQuery[] = [];
  const descriptor: GitProviderDescriptor = {
    id: "github",
    label: "GitHub",
    description: "GitHub provider",
    capabilities: { supportsPullRequests, supportsPullRequestReview: false },
  };
  const pullRequestPort: PullRequestProviderPort = {
    providerId: "github",
    listOpen: unexpected,
    findOpenForSourceBranch: unexpected,
    findLatestMergedForSourceBranch: unexpected,
    getByNumber: unexpected,
    refresh: unexpected,
    resolvePublishRemote: unexpected,
    upsert: unexpected,
    search: ({ query }) => {
      queries.push(query);
      return search(query);
    },
  };
  const capabilityError = (capability: "pull_requests" | "pull_request_review" | "issues") =>
    Effect.fail(
      new GitProviderCapabilityError({
        providerId: "github",
        capability,
        message: `GitHub does not support ${capability}.`,
      }),
    );
  const provider: GitProviderPort = {
    getDescriptor: () => descriptor,
    repository: () => ({
      detectRepository: unexpected,
      getRepository: unexpected,
      getMapping: unexpected,
    }),
    health: () => ({ getStatus: unexpected }),
    pullRequests: () =>
      supportsPullRequests ? Effect.succeed(pullRequestPort) : capabilityError("pull_requests"),
    pullRequestReview: () => capabilityError("pull_request_review"),
    issues: () => capabilityError("issues"),
  };
  const taskReader: Pick<TaskReader, "getTask"> = {
    getTask: () =>
      Effect.succeed(
        taskCardFixture({
          artifactSummary: emptyArtifactSummary(),
          runnerId: null,
          id: "task-1",
          title: "Task",
          status: "open",
          issueType: "task",
          pullRequest,
          createdAt: "2026-07-10T08:00:00.000Z",
          updatedAt: "2026-07-10T08:00:00.000Z",
        }),
      ),
  };
  const service = createPullRequestSearchService({
    resolver: Effect.runSync(createGitProviderResolver([provider])),
    taskReader,
    workspaceSettingsService: {
      getLocalRepoConfig: () =>
        Effect.succeed(repoConfigFixture({ git: { provider: { id: "github", enabled: true } } })),
    },
  });
  return { service, queries };
};

const answer =
  (linked: PullRequestsSearchResult = { items: [], recentOnly: false }) =>
  (query: PullRequestSearchQuery) =>
    Effect.succeed(query.kind === "number" ? linked : { items: recentItems, recentOnly: false });

const recentForTask = {
  workspaceId: "repo",
  query: { kind: "recent", taskId: "task-1" },
} as const;

describe("createPullRequestSearchService", () => {
  test("puts a linked pull request of the newest ones first without another read", async () => {
    const { service, queries } = makeService({
      pullRequest: linkedPullRequest({ number: 25, url: item(25).url }),
      search: answer(),
    });

    const result = await Effect.runPromise(service.search(recentForTask));

    expect(result.items.map((row) => row.number)).toEqual([
      25,
      ...recentItems.map((row) => row.number).filter((number) => number !== 25),
    ]);
    expect(queries).toEqual([{ kind: "recent" }]);
  });

  test("keeps 20 rows when an older linked pull request comes first", async () => {
    const { service } = makeService({
      pullRequest: linkedPullRequest(),
      search: answer({ items: [item(5)], recentOnly: false }),
    });

    const result = await Effect.runPromise(service.search(recentForTask));

    expect(result.items).toHaveLength(20);
    expect(result.items[0]?.number).toBe(5);
    expect(result.items.at(-1)?.number).toBe(12);
  });

  test.each([
    {
      name: "the found pull request has another URL",
      pullRequest: linkedPullRequest(),
      linkedItems: [item(5, "https://github.com/other/app/pull/5")],
    },
    {
      name: "the linked pull request no longer exists",
      pullRequest: linkedPullRequest(),
      linkedItems: [],
    },
  ])("returns the recent list when $name", async ({ pullRequest, linkedItems }) => {
    const { service } = makeService({
      pullRequest,
      search: answer({ items: [...linkedItems], recentOnly: false }),
    });

    const result = await Effect.runPromise(service.search(recentForTask));

    expect(result.items).toEqual(recentItems);
  });

  test("does not look up a linked pull request of another provider", async () => {
    const { service, queries } = makeService({
      pullRequest: linkedPullRequest({ providerId: "gitlab" satisfies GitProviderId }),
      search: answer(),
    });

    const result = await Effect.runPromise(service.search(recentForTask));

    expect(result.items).toEqual(recentItems);
    expect(queries).toEqual([{ kind: "recent" }]);
  });

  test("ignores the task for a title search", async () => {
    const { service, queries } = makeService({
      pullRequest: linkedPullRequest(),
      search: answer(),
    });

    await Effect.runPromise(
      service.search({ ...recentForTask, query: { kind: "title", text: "login" } }),
    );

    expect(queries).toEqual([{ kind: "title", text: "login" }]);
  });

  test("fails the read when the linked pull request lookup fails", async () => {
    const { service } = makeService({
      pullRequest: linkedPullRequest(),
      search: (query) =>
        query.kind === "number"
          ? Effect.fail(
              new HostOperationError({
                operation: "github.pullRequests.search",
                message: "API rate limit exceeded.",
              }),
            )
          : Effect.succeed({ items: recentItems, recentOnly: false }),
    });

    const failure = await Effect.runPromise(service.search(recentForTask).pipe(Effect.flip));

    expect(failure.message).toBe("API rate limit exceeded.");
  });

  test("fails with the capability error when the provider has no pull requests", async () => {
    const { service } = makeService({ supportsPullRequests: false, search: answer() });

    const failure = await Effect.runPromise(service.search(recentForTask).pipe(Effect.flip));

    expect(failure).toBeInstanceOf(GitProviderCapabilityError);
  });
});
