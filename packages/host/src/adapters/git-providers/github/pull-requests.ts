import {
  GITHUB_PROVIDER_DESCRIPTOR,
  type GithubGitProviderRepository,
  PULL_REQUEST_SEARCH_LIMIT,
  type PullRequest,
  type PullRequestSearchItem,
  type PullRequestSearchQuery,
  type TaskApprovalContext,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { checkoutBranch } from "../../../domain/task";
import {
  HostOperationError,
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../../../effect/host-errors";
import { runGithubApi, type GithubCli } from "./cli";
import { githubGraphqlErrorsSchema, isGithubGraphqlNotFound } from "./graphql-errors";
import { parsePullRequestSearchItems } from "../pull-request-search-items";
import type {
  GitProviderRepositoryPort,
  ProviderPullRequest,
  PullRequestProviderPort,
} from "../../../ports/git-provider-port";
import {
  GITHUB_PULL_LIST_FILTER,
  githubPullRequestState,
  isEditablePullRequest,
  parseGithubPullListResponse,
  parseGithubPullResponse,
  parseGithubSameRepositoryPullRows,
} from "./pull-request-model";

const GITHUB_PROVIDER_ID = GITHUB_PROVIDER_DESCRIPTOR.id;
/** One `gh` run reads all pages of the open list, so it needs more time than one request. */
const OPEN_LIST_TIMEOUT_MS = 60_000;

export const createGithubPullRequestProviderPort = ({
  githubCli,
  repositoryPort,
}: {
  githubCli: GithubCli;
  repositoryPort: GitProviderRepositoryPort<GithubGitProviderRepository>;
}): PullRequestProviderPort => {
  const getByNumber: PullRequestProviderPort["getByNumber"] = (input) =>
    Effect.gen(function* () {
      const { repository } = yield* repositoryPort.getMapping(input.repoConfig);
      return yield* getPullRequest(githubCli, input.repoConfig.repoPath, repository, input.number);
    });

  return {
    providerId: GITHUB_PROVIDER_ID,
    findOpenForSourceBranch: (input) =>
      Effect.gen(function* () {
        const { repository } = yield* repositoryPort.getMapping(input.repoConfig);
        const pullRequests = yield* listPullRequests(
          githubCli,
          input.repoConfig.repoPath,
          repository,
          input.sourceBranch,
          "open",
        );
        return yield* Effect.try({
          try: () => selectOpenPullRequest(pullRequests, input.sourceBranch),
          catch: toPullRequestValidationError,
        });
      }),
    findLatestMergedForSourceBranch: (input) =>
      Effect.gen(function* () {
        const { repository } = yield* repositoryPort.getMapping(input.repoConfig);
        const pullRequests = yield* listPullRequests(
          githubCli,
          input.repoConfig.repoPath,
          repository,
          input.sourceBranch,
          "all",
        );
        return yield* Effect.try({
          try: () => selectLatestMergedPullRequest(pullRequests),
          catch: toPullRequestValidationError,
        });
      }),
    listOpen: (input) =>
      Effect.gen(function* () {
        const repository = yield* repositoryPort.getRepository(input.repoConfig);
        const rows = yield* runGithubApi(
          githubCli,
          input.repoConfig.repoPath,
          repository.host,
          [
            "api",
            "--paginate",
            "--method",
            "GET",
            `repos/${repository.owner}/${repository.name}/pulls`,
            "-f",
            "state=open",
            "-f",
            "per_page=100",
            "--jq",
            GITHUB_PULL_LIST_FILTER,
          ],
          { timeoutMs: OPEN_LIST_TIMEOUT_MS },
        );
        return yield* Effect.try({
          try: () => parseGithubSameRepositoryPullRows(rows),
          catch: toPullRequestValidationError,
        });
      }),
    getByNumber,
    refresh: (input) =>
      Effect.gen(function* () {
        yield* checkPullRequestProvider(input.linkedPullRequest);
        const repository = yield* repositoryPort.getRepository(input.repoConfig);
        return yield* getPullRequest(
          githubCli,
          input.repoConfig.repoPath,
          repository,
          input.linkedPullRequest.number,
        );
      }),
    resolvePublishRemote: (input) =>
      repositoryPort.getMapping(input.repoConfig).pipe(Effect.map(({ remoteName }) => remoteName)),
    upsert: (input) =>
      Effect.gen(function* () {
        const { repository } = yield* repositoryPort.getMapping(input.repoConfig);
        return yield* upsertPullRequest(
          githubCli,
          input.repoConfig.repoPath,
          repository,
          input.approval,
          input.title,
          input.body,
        );
      }),
    search: (input) =>
      Effect.gen(function* () {
        const repository = yield* repositoryPort.getRepository(input.repoConfig);
        return yield* searchPullRequests(
          githubCli,
          input.repoConfig.repoPath,
          repository,
          input.query,
        );
      }),
  };
};

const checkPullRequestProvider = (
  pullRequest: PullRequest | undefined,
): Effect.Effect<void, HostValidationErrorAggregate> => {
  if (pullRequest === undefined || pullRequest.providerId === GITHUB_PROVIDER_ID) {
    return Effect.void;
  }
  return Effect.fail(
    new HostValidationError({
      field: "pullRequest.providerId",
      message: `Pull request provider '${pullRequest.providerId}' does not match configured provider '${GITHUB_PROVIDER_ID}'.`,
      details: {
        linkedProviderId: pullRequest.providerId,
        configuredProviderId: GITHUB_PROVIDER_ID,
      },
    }),
  );
};

const toPullRequestValidationError = (cause: unknown): HostValidationErrorAggregate =>
  cause instanceof HostValidationError
    ? cause
    : new HostValidationError({
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      });

const selectOpenPullRequest = (
  pullRequests: readonly ProviderPullRequest[],
  sourceBranch: string,
): ProviderPullRequest | undefined => {
  if (pullRequests.length > 1) {
    throw new HostValidationError({
      field: "sourceBranch",
      message: `Multiple pull requests were found for branch ${sourceBranch} while querying state=open.`,
      details: { sourceBranch },
    });
  }
  return pullRequests[0];
};

const selectLatestMergedPullRequest = (
  pullRequests: readonly ProviderPullRequest[],
): ProviderPullRequest | undefined =>
  pullRequests
    .filter((pullRequest) => pullRequest.record.state === "merged")
    .map((pullRequest) => {
      const mergedAt = pullRequest.record.mergedAt;
      if (mergedAt === undefined) {
        throw new HostValidationError({
          field: "mergedAt",
          message: `GitHub merged pull request ${pullRequest.record.number} has no merge timestamp.`,
          details: { pullRequestNumber: pullRequest.record.number },
        });
      }
      return { mergedAt, pullRequest };
    })
    .sort((left, right) => left.mergedAt.localeCompare(right.mergedAt))
    .at(-1)?.pullRequest;

const listPullRequests = (
  githubCli: GithubCli,
  repoPath: string,
  repository: GithubGitProviderRepository,
  sourceBranch: string,
  state: "open" | "all",
) =>
  Effect.gen(function* () {
    const repoSlug = `${repository.owner}/${repository.name}`;
    const payload = yield* runGithubApi(githubCli, repoPath, repository.host, [
      "api",
      "--paginate",
      "--slurp",
      "--method",
      "GET",
      `repos/${repoSlug}/pulls`,
      "-f",
      `state=${state}`,
      "-f",
      `head=${repository.owner}:${sourceBranch}`,
    ]);
    return yield* Effect.try({
      try: () => parseGithubPullListResponse(payload),
      catch: toPullRequestValidationError,
    });
  });

const getPullRequest = (
  githubCli: GithubCli,
  repoPath: string,
  repository: GithubGitProviderRepository,
  number: number,
) =>
  Effect.gen(function* () {
    const repoSlug = `${repository.owner}/${repository.name}`;
    const payload = yield* runGithubApi(githubCli, repoPath, repository.host, [
      "api",
      `repos/${repoSlug}/pulls/${number}`,
    ]);
    return yield* Effect.try({
      try: () => parseGithubPullResponse(payload),
      catch: toPullRequestValidationError,
    });
  });

const upsertPullRequest = (
  githubCli: GithubCli,
  repoPath: string,
  repository: GithubGitProviderRepository,
  approval: TaskApprovalContext,
  title: string,
  body: string,
) =>
  Effect.gen(function* () {
    const repoSlug = `${repository.owner}/${repository.name}`;
    const existingPullRequest = approval.pullRequest;
    yield* checkPullRequestProvider(existingPullRequest);
    const args =
      existingPullRequest !== undefined && isEditablePullRequest(existingPullRequest)
        ? [
            "api",
            "--method",
            "PATCH",
            `repos/${repoSlug}/pulls/${existingPullRequest.number}`,
            "-f",
            `title=${title.trim()}`,
            "-f",
            `body=${body}`,
          ]
        : [
            "api",
            "--method",
            "POST",
            `repos/${repoSlug}/pulls`,
            "-f",
            `title=${title.trim()}`,
            "-f",
            `head=${approval.sourceBranch}`,
            "-f",
            `base=${checkoutBranch(approval.targetBranch)}`,
            "-f",
            `body=${body}`,
          ];
    const payload = yield* runGithubApi(githubCli, repoPath, repository.host, args);
    const pullRequest = yield* Effect.try({
      try: () => parseGithubPullResponse(payload),
      catch: toPullRequestValidationError,
    });
    return pullRequest.record;
  });

/** The shape of a search row. `parsePullRequestSearchItems` checks its title and URL. */
const githubSearchNodeSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean(),
});
type GithubSearchNode = z.infer<typeof githubSearchNodeSchema>;

/** The parts of a response that every search reads. Each query kind then reads its own `data`. */
const githubSearchResponseSchema = z.object({
  data: z.unknown(),
  errors: githubGraphqlErrorsSchema,
  /** An HTTP error body, such as a secondary rate limit, has only a message. */
  message: z.string().optional(),
});
type GithubSearchResponse = z.infer<typeof githubSearchResponseSchema>;

const nodesSchema = z.array(githubSearchNodeSchema);
const recentDataSchema = z.object({
  repository: z.object({ pullRequests: z.object({ nodes: nodesSchema }) }),
});
const titleDataSchema = z.object({
  repository: z.object({
    pullRequests: z.object({
      nodes: nodesSchema,
      pageInfo: z.object({ hasNextPage: z.boolean() }),
    }),
  }),
  search: z.object({ nodes: nodesSchema }),
});
const numberDataSchema = z.object({
  repository: z.object({ pullRequest: githubSearchNodeSchema.nullable() }),
});

const SEARCH_NODE_FIELDS = "number title url state isDraft";
/**
 * GitHub search matches whole words only. A title search therefore also reads the newest pull
 * requests, at most one GraphQL page, and keeps each one whose title contains the text.
 */
const TITLE_SCAN_SIZE = 100;
const RECENT_PULL_REQUESTS = (first: number) =>
  `pullRequests(first: ${first}, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ${SEARCH_NODE_FIELDS} } pageInfo { hasNextPage } }`;

/** The GraphQL query and its variables for one search. The variables keep user text out of the query. */
const githubSearchRequest = (
  repository: GithubGitProviderRepository,
  query: PullRequestSearchQuery,
) => {
  const owner = ["-f", `owner=${repository.owner}`, "-f", `name=${repository.name}`];
  switch (query.kind) {
    case "recent":
      return {
        graphql: `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${RECENT_PULL_REQUESTS(PULL_REQUEST_SEARCH_LIMIT)} } }`,
        fields: owner,
      };
    case "number":
      return {
        graphql: `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${SEARCH_NODE_FIELDS} } } }`,
        fields: [...owner, "-F", `number=${query.number}`],
      };
    case "title":
      return {
        graphql: `query($owner: String!, $name: String!, $search: String!) { repository(owner: $owner, name: $name) { ${RECENT_PULL_REQUESTS(TITLE_SCAN_SIZE)} } search(type: ISSUE, first: ${PULL_REQUEST_SEARCH_LIMIT}, query: $search) { nodes { ... on PullRequest { ${SEARCH_NODE_FIELDS} } } } }`,
        fields: [
          ...owner,
          "-f",
          `search=repo:${repository.owner}/${repository.name} is:pr in:title ${JSON.stringify(query.text)} sort:created-desc`,
        ],
      };
  }
};

const githubSearchItem = (node: GithubSearchNode): PullRequestSearchItem => ({
  number: node.number,
  title: node.title,
  url: node.url,
  state: githubPullRequestState({
    merged: node.state === "MERGED",
    open: node.state === "OPEN",
    draft: node.isDraft,
  }),
});

/** The response of a command, or null when its output is no GitHub response. */
const readSearchResponse = (stdout: string): GithubSearchResponse | null => {
  if (!stdout.trim().startsWith("{")) return null;
  try {
    return githubSearchResponseSchema.safeParse(JSON.parse(stdout)).data ?? null;
  } catch {
    // Output that is not JSON has no GitHub message. The caller reports the command output.
    return null;
  }
};

/** Only GitHub's own answer that the number has no pull request counts as no match. */
const isMissingPullRequest = (response: GithubSearchResponse | null): boolean =>
  response !== null &&
  numberDataSchema.safeParse(response.data).data?.repository.pullRequest === null &&
  isGithubGraphqlNotFound(response.errors, "repository/pullRequest");

/**
 * The title matches: the whole-word matches of GitHub search in every pull request, and the newest
 * pull requests whose title contains the text, newest first.
 */
const titleMatches = (data: z.infer<typeof titleDataSchema>, text: string) => {
  const recentPage = data.repository.pullRequests;
  const needle = text.toLowerCase();
  const byNumber = new Map<number, GithubSearchNode>();
  for (const node of data.search.nodes) byNumber.set(node.number, node);
  for (const node of recentPage.nodes) {
    if (node.title.toLowerCase().includes(needle)) byNumber.set(node.number, node);
  }
  return {
    // GitHub numbers the pull requests of a repository in creation order.
    nodes: [...byNumber.values()]
      .toSorted((left, right) => right.number - left.number)
      .slice(0, PULL_REQUEST_SEARCH_LIMIT),
    // Older titles stay unread for parts of words.
    recentOnly: recentPage.pageInfo.hasNextPage,
  };
};

/** The rows of a response, or undefined when its data does not fit the query. */
const searchNodes = (
  response: GithubSearchResponse,
  query: PullRequestSearchQuery,
): { nodes: GithubSearchNode[]; recentOnly: boolean } | undefined => {
  const { data } = response;
  switch (query.kind) {
    case "title": {
      const parsed = titleDataSchema.safeParse(data);
      return parsed.success ? titleMatches(parsed.data, query.text) : undefined;
    }
    case "recent": {
      const nodes = recentDataSchema.safeParse(data).data?.repository.pullRequests.nodes;
      return nodes === undefined ? undefined : { nodes, recentOnly: false };
    }
    case "number": {
      const node = numberDataSchema.safeParse(data).data?.repository.pullRequest;
      return node ? { nodes: [node], recentOnly: false } : undefined;
    }
  }
};

const searchPullRequests = (
  githubCli: GithubCli,
  repoPath: string,
  repository: GithubGitProviderRepository,
  query: PullRequestSearchQuery,
) =>
  Effect.gen(function* () {
    const request = githubSearchRequest(repository, query);
    const command = yield* githubCli.resolve();
    const result = yield* command.run([
      "api",
      "--hostname",
      repository.host,
      "graphql",
      "-f",
      `query=${request.graphql}`,
      ...request.fields,
    ]);
    const response = readSearchResponse(result.stdout);
    if (query.kind === "number" && isMissingPullRequest(response)) {
      return { items: [], recentOnly: false };
    }
    // `gh` exits with an error for a GraphQL or HTTP error and prints the response, when it has one.
    const errorMessage = response?.errors?.[0]?.message ?? response?.message;
    if (!result.ok || errorMessage !== undefined) {
      return yield* new HostOperationError({
        operation: "github.pullRequests.search",
        message:
          errorMessage ??
          (result.stderr.trim() ||
            "GitHub pull request search failed. Check GitHub access and retry."),
        details: { repoPath },
      });
    }
    const matches = response === null ? undefined : searchNodes(response, query);
    if (matches === undefined) {
      return yield* new HostOperationError({
        operation: "github.pullRequests.search",
        message: "GitHub returned invalid pull request data. Retry the search.",
      });
    }
    const items = yield* parsePullRequestSearchItems("GitHub", matches.nodes.map(githubSearchItem));
    return { items, recentOnly: matches.recentOnly };
  });
