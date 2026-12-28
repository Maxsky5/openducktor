import type { GitProviderReadScope } from "../../../ports/git-provider-workspace";
import {
  AZURE_DEVOPS_PROVIDER_DESCRIPTOR,
  type AzureDevOpsRepository,
  PULL_REQUEST_SEARCH_LIMIT,
  type PullRequestSearchQuery,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { checkoutBranch } from "../../../domain/task";
import {
  type HostError,
  HostValidationError,
  toHostValidationError,
} from "../../../effect/host-errors";
import type {
  GitProviderRepositoryPort,
  ProviderPullRequest,
  PullRequestProviderPort,
} from "../../../ports/git-provider-port";
import type { AzureDevOpsJson } from "./json";
import {
  headRef,
  parseAzurePullRequest,
  requireAzureLinkedRepository,
  requireRecord,
  requireString,
  type ResolvedAzureDevOpsRepository,
} from "./models";
import { resolveAzureRepository } from "./resolve-repository";
import type { AzureDevOpsRestClient } from "./rest-client";
import { parsePullRequestSearchItems } from "../pull-request-search-items";

// The REST API has no title filter, so a title search reads only the two newest pages.
const TITLE_SEARCH_PAGE_SIZE = 100;
const PULL_REQUEST_NOT_FOUND_TYPE_KEY = "GitPullRequestNotFoundException";

const PROVIDER_ID = AZURE_DEVOPS_PROVIDER_DESCRIPTOR.id;

export const createAzureDevOpsPullRequestPort = ({
  client,
  repositoryPort,
}: {
  client: AzureDevOpsRestClient;
  repositoryPort: GitProviderRepositoryPort<AzureDevOpsRepository>;
}): PullRequestProviderPort => {
  const resolve = (repoConfig: GitProviderReadScope) =>
    resolveAzureRepository({
      client,
      repositoryPort,
      repoConfig,
      operation: "resolve repository",
    });

  const getByNumber: PullRequestProviderPort["getByNumber"] = (input) =>
    Effect.gen(function* () {
      const repository = yield* resolve(input.repoConfig);
      return yield* getPullRequest(client, input.repoConfig, repository, input.number);
    });

  return {
    providerId: PROVIDER_ID,
    findOpenForSourceBranch(input) {
      return Effect.gen(function* () {
        const repository = yield* resolve(input.repoConfig);
        return yield* findSingleActive(client, input.repoConfig, repository, input.sourceBranch);
      });
    },
    findLatestMergedForSourceBranch(input) {
      return Effect.gen(function* () {
        const repository = yield* resolve(input.repoConfig);
        const pullRequests = yield* listPullRequests(
          client,
          input.repoConfig,
          repository,
          input.sourceBranch,
          "completed",
        );
        return pullRequests
          .filter((pullRequest) => pullRequest.record.state === "merged")
          .sort((left, right) =>
            (left.record.mergedAt ?? "").localeCompare(right.record.mergedAt ?? ""),
          )
          .at(-1);
      });
    },
    listOpen(input) {
      return Effect.gen(function* () {
        const repository = yield* resolve(input.repoConfig);
        const values = yield* readPullRequestPages(client, input.repoConfig, repository, {
          "searchCriteria.status": "active",
        });
        return yield* Effect.try({
          try: () =>
            values
              // A pull request from a fork has `forkSource`, and its branch is in another repository.
              .filter((value) => requireRecord(value, "pullRequest").forkSource === undefined)
              .map((value) => parseAzurePullRequest(value, repository)),
          catch: toHostValidationError,
        });
      });
    },
    getByNumber,
    refresh(input) {
      return Effect.gen(function* () {
        yield* requireAzureLinkedRepository(input.linkedPullRequest);
        const repository = yield* resolve(input.repoConfig);
        yield* requireAzureLinkedRepository(input.linkedPullRequest, repository);
        return yield* getPullRequest(
          client,
          input.repoConfig,
          repository,
          input.linkedPullRequest.number,
        );
      });
    },
    resolvePublishRemote: (input) =>
      repositoryPort.getMapping(input.repoConfig).pipe(Effect.map(({ remoteName }) => remoteName)),
    upsert(input) {
      return Effect.gen(function* () {
        const linkedPullRequest = input.approval.pullRequest;
        if (linkedPullRequest) {
          yield* requireAzureLinkedRepository(linkedPullRequest);
        }
        const repository = yield* resolve(input.repoConfig);
        const sourceBranch = input.approval.sourceBranch;
        const targetBranch = checkoutBranch(input.approval.targetBranch);
        let intended: ProviderPullRequest | undefined;
        if (linkedPullRequest) {
          yield* requireAzureLinkedRepository(linkedPullRequest, repository);
          intended = yield* getPullRequest(
            client,
            input.repoConfig,
            repository,
            linkedPullRequest.number,
          );
          if (intended.record.state !== "open" && intended.record.state !== "draft") {
            return yield* Effect.fail(
              new HostValidationError({
                field: "pullRequest.state",
                message: "The linked Azure DevOps pull request is no longer editable.",
              }),
            );
          }
        } else {
          intended = yield* findSingleActive(client, input.repoConfig, repository, sourceBranch);
        }
        if (intended && intended.sourceBranch !== sourceBranch) {
          return yield* Effect.fail(
            new HostValidationError({
              field: "sourceBranch",
              message: `Azure DevOps pull request ${intended.record.number} uses source branch ${intended.sourceBranch}, not ${sourceBranch}.`,
            }),
          );
        }
        if (intended && intended.targetBranch !== targetBranch) {
          return yield* Effect.fail(
            new HostValidationError({
              field: "targetBranch",
              message: `Azure DevOps pull request ${intended.record.number} targets ${intended.targetBranch}, not ${targetBranch}.`,
            }),
          );
        }
        const response = yield* client.request(input.repoConfig, repository, {
          operation: intended ? "update pull request" : "create pull request",
          path: intended
            ? `git/repositories/${encodeURIComponent(repository.repositoryId)}/pullrequests/${intended.record.number}`
            : `git/repositories/${encodeURIComponent(repository.repositoryId)}/pullrequests`,
          method: intended ? "PATCH" : "POST",
          body: intended
            ? { title: input.title.trim(), description: input.body }
            : {
                sourceRefName: headRef(sourceBranch),
                targetRefName: headRef(targetBranch),
                title: input.title.trim(),
                description: input.body,
              },
        });
        return yield* Effect.try({
          try: () => parseAzurePullRequest(response.body, repository).record,
          catch: toHostValidationError,
        });
      });
    },
    search(input) {
      return Effect.gen(function* () {
        const repository = yield* resolve(input.repoConfig);
        return yield* searchPullRequests(client, input.repoConfig, repository, input.query);
      });
    },
  };
};

const searchPullRequests = (
  client: AzureDevOpsRestClient,
  repoConfig: GitProviderReadScope,
  repository: ResolvedAzureDevOpsRepository,
  query: PullRequestSearchQuery,
) =>
  Effect.gen(function* () {
    const listPath = `git/repositories/${encodeURIComponent(repository.repositoryId)}/pullrequests`;
    const readPage = (top: number, skip: number) =>
      client.readOffsetPage(
        repoConfig,
        repository,
        {
          operation: "search pull requests",
          path: listPath,
          query: { "searchCriteria.status": "all" },
        },
        { top, skip },
      );

    switch (query.kind) {
      case "recent": {
        const values = yield* readPage(PULL_REQUEST_SEARCH_LIMIT, 0);
        return { items: yield* toSearchItems(values, repository), recentOnly: false };
      }
      case "number": {
        const found = yield* client
          .request(repoConfig, repository, {
            operation: "read pull request",
            path: `${listPath}/${query.number}`,
          })
          .pipe(
            Effect.map((response) => [response.body]),
            Effect.catchTag("HostOperationError", (error) =>
              error.details !== undefined &&
              "typeKey" in error.details &&
              error.details.typeKey === PULL_REQUEST_NOT_FOUND_TYPE_KEY
                ? Effect.succeed([])
                : Effect.fail(error),
            ),
          );
        return { items: yield* toSearchItems(found, repository), recentOnly: false };
      }
      case "title": {
        const values = yield* readPage(TITLE_SEARCH_PAGE_SIZE, 0);
        let olderUnread = false;
        if (values.length === TITLE_SEARCH_PAGE_SIZE) {
          // The second page asks for one more row. That row only tells that older pull requests
          // exist, so the search does not match it.
          const second = yield* readPage(TITLE_SEARCH_PAGE_SIZE + 1, TITLE_SEARCH_PAGE_SIZE);
          olderUnread = second.length > TITLE_SEARCH_PAGE_SIZE;
          values.push(...second.slice(0, TITLE_SEARCH_PAGE_SIZE));
        }
        const text = query.text.toLowerCase();
        const items = yield* toSearchItems(values, repository);
        return {
          items: items
            .filter((item) => item.title.toLowerCase().includes(text))
            .slice(0, PULL_REQUEST_SEARCH_LIMIT),
          recentOnly: olderUnread,
        };
      }
    }
  });

/** Maps pull requests to search rows, newest first by creation date. */
const toSearchItems = (
  values: readonly AzureDevOpsJson[],
  repository: ResolvedAzureDevOpsRepository,
) =>
  Effect.try({
    try: () =>
      values
        .map((value) => {
          const { record } = parseAzurePullRequest(value, repository);
          const title = requireString(
            requireRecord(value, "pullRequest").title,
            "pullRequest.title",
          );
          return {
            createdAt: Date.parse(record.createdAt),
            item: { number: record.number, title, url: record.url, state: record.state },
          };
        })
        .toSorted((left, right) => right.createdAt - left.createdAt)
        .map(({ item }) => item),
    catch: toHostValidationError,
  }).pipe(Effect.flatMap((items) => parsePullRequestSearchItems("Azure DevOps", items)));

const readPullRequestPages = (
  client: AzureDevOpsRestClient,
  repoConfig: GitProviderReadScope,
  repository: ResolvedAzureDevOpsRepository,
  query: Record<string, string>,
) =>
  client.readOffsetPages(repoConfig, repository, {
    operation: "list pull requests",
    path: `git/repositories/${encodeURIComponent(repository.repositoryId)}/pullrequests`,
    query,
  });

const listPullRequests = (
  client: AzureDevOpsRestClient,
  repoConfig: GitProviderReadScope,
  repository: ResolvedAzureDevOpsRepository,
  sourceBranch: string,
  status: "active" | "completed",
) =>
  readPullRequestPages(client, repoConfig, repository, {
    "searchCriteria.status": status,
    "searchCriteria.sourceRefName": headRef(sourceBranch),
  }).pipe(
    Effect.flatMap((values) =>
      Effect.try({
        try: () => values.map((value) => parseAzurePullRequest(value, repository)),
        catch: toHostValidationError,
      }),
    ),
  );

const findSingleActive = (
  client: AzureDevOpsRestClient,
  repoConfig: GitProviderReadScope,
  repository: ResolvedAzureDevOpsRepository,
  sourceBranch: string,
): Effect.Effect<ProviderPullRequest | undefined, HostError> =>
  Effect.gen(function* () {
    const pullRequests = yield* listPullRequests(
      client,
      repoConfig,
      repository,
      sourceBranch,
      "active",
    );
    if (pullRequests.length > 1) {
      return yield* new HostValidationError({
        field: "sourceBranch",
        message: `Several active Azure DevOps pull requests use source branch ${sourceBranch}. Link the intended pull request before retrying.`,
      });
    }
    return pullRequests[0];
  });

const getPullRequest = (
  client: AzureDevOpsRestClient,
  repoConfig: GitProviderReadScope,
  repository: ResolvedAzureDevOpsRepository,
  number: number,
) =>
  client
    .request(repoConfig, repository, {
      operation: "read pull request",
      path: `git/repositories/${encodeURIComponent(repository.repositoryId)}/pullrequests/${number}`,
    })
    .pipe(
      Effect.flatMap((response) =>
        Effect.try({
          try: () => parseAzurePullRequest(response.body, repository),
          catch: toHostValidationError,
        }),
      ),
    );
