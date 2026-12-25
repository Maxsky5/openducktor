import {
  AZURE_DEVOPS_PROVIDER_DESCRIPTOR,
  type AzureDevOpsRepository,
  PULL_REQUEST_SEARCH_LIMIT,
  type PullRequestSearchQuery,
} from "@openducktor/contracts";
import { azureDevOpsResolvedRepositoryIdentity } from "@openducktor/core";
import { Effect } from "effect";
import { checkoutBranch } from "../../../domain/task";
import { HostValidationError } from "../../../effect/host-errors";
import type {
  GitProviderRepositoryPort,
  ProviderPullRequest,
  PullRequestProviderPort,
} from "../../../ports/git-provider-port";
import type { AzureDevOpsJson } from "./json";
import {
  headRef,
  parseAzurePullRequest,
  parseAzureRepository,
  requireAzureLinkedRepository,
  requireRecord,
  requireString,
  type ResolvedAzureDevOpsRepository,
} from "./models";
import type { AzureDevOpsRestClient } from "./rest-client";
import { parsePullRequestSearchItems } from "../pull-request-search-items";

// A title search reads at most this many of the newest pull requests, because the REST API has
// no title filter.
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
  const resolve = (
    repoConfig: Parameters<PullRequestProviderPort["getByNumber"]>[0]["repoConfig"],
  ) =>
    Effect.gen(function* () {
      const configured = yield* repositoryPort.getRepository(repoConfig);
      if (configured.providerId !== PROVIDER_ID) {
        return yield* Effect.fail(
          new HostValidationError({
            field: "git.provider.repository",
            message: "Azure DevOps repository settings are required.",
          }),
        );
      }
      const response = yield* client.request(repoConfig, configured, {
        operation: "resolve repository",
        path: `git/repositories/${encodeURIComponent(configured.name)}`,
      });
      return yield* Effect.try({
        try: () => parseAzureRepository(response.body, configured),
        catch: asValidationError,
      });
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
        const pullRequests = yield* listPullRequests(
          client,
          input.repoConfig,
          repository,
          input.sourceBranch,
          "active",
        );
        if (pullRequests.length > 1) {
          return yield* Effect.fail(
            new HostValidationError({
              field: "sourceBranch",
              message: `Several active Azure DevOps pull requests use source branch ${input.sourceBranch}. Link the intended pull request before retrying.`,
            }),
          );
        }
        return pullRequests[0];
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
          catch: asValidationError,
        });
      });
    },
    getByNumber,
    refresh(input) {
      return Effect.gen(function* () {
        yield* Effect.try({
          try: () => requireAzureLinkedRepository(input.linkedPullRequest),
          catch: asValidationError,
        });
        const repository = yield* resolve(input.repoConfig);
        yield* Effect.try({
          try: () =>
            requireAzureLinkedRepository(
              input.linkedPullRequest,
              azureDevOpsResolvedRepositoryIdentity(repository),
            ),
          catch: asValidationError,
        });
        return yield* getPullRequest(
          client,
          input.repoConfig,
          repository,
          input.linkedPullRequest.number,
        );
      });
    },
    requireListedLink: ({ linkedPullRequest, listed }) =>
      Effect.try({
        try: () =>
          requireAzureLinkedRepository(linkedPullRequest, listed.record.repositoryIdentity),
        catch: asValidationError,
      }),
    resolvePublishRemote: (input) =>
      repositoryPort.getMapping(input.repoConfig).pipe(Effect.map(({ remoteName }) => remoteName)),
    upsert(input) {
      return Effect.gen(function* () {
        const linkedPullRequest = input.approval.pullRequest;
        if (linkedPullRequest) {
          yield* Effect.try({
            try: () => requireAzureLinkedRepository(linkedPullRequest),
            catch: asValidationError,
          });
        }
        const repository = yield* resolve(input.repoConfig);
        const sourceBranch = input.approval.sourceBranch;
        const targetBranch = checkoutBranch(input.approval.targetBranch);
        let intended: ProviderPullRequest | undefined;
        if (linkedPullRequest) {
          yield* Effect.try({
            try: () =>
              requireAzureLinkedRepository(
                linkedPullRequest,
                azureDevOpsResolvedRepositoryIdentity(repository),
              ),
            catch: asValidationError,
          });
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
          const candidates = yield* listPullRequests(
            client,
            input.repoConfig,
            repository,
            sourceBranch,
            "active",
          );
          if (candidates.length > 1) {
            return yield* Effect.fail(
              new HostValidationError({
                field: "sourceBranch",
                message: `Several active Azure DevOps pull requests use source branch ${sourceBranch}. Link the intended pull request before retrying.`,
              }),
            );
          }
          intended = candidates[0];
        }
        if (intended?.sourceBranch !== undefined && intended.sourceBranch !== sourceBranch) {
          return yield* Effect.fail(
            new HostValidationError({
              field: "sourceBranch",
              message: `Azure DevOps pull request ${intended.record.number} uses source branch ${intended.sourceBranch}, not ${sourceBranch}.`,
            }),
          );
        }
        if (intended?.targetBranch !== undefined && intended.targetBranch !== targetBranch) {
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
          catch: asValidationError,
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

type RepoConfigInput = Parameters<PullRequestProviderPort["getByNumber"]>[0]["repoConfig"];

const searchPullRequests = (
  client: AzureDevOpsRestClient,
  repoConfig: RepoConfigInput,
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
    catch: asValidationError,
  }).pipe(Effect.flatMap((items) => parsePullRequestSearchItems("Azure DevOps", items)));

const readPullRequestPages = (
  client: AzureDevOpsRestClient,
  repoConfig: RepoConfigInput,
  repository: ResolvedAzureDevOpsRepository,
  query: Record<string, string>,
) =>
  client.readOffsetPages(repoConfig, repository, {
    operation: "list pull requests",
    path: `git/repositories/${encodeURIComponent(repository.repositoryId)}/pullrequests`,
    query: { ...query, $top: 100 },
  });

const listPullRequests = (
  client: AzureDevOpsRestClient,
  repoConfig: RepoConfigInput,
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
        catch: asValidationError,
      }),
    ),
  );

const getPullRequest = (
  client: AzureDevOpsRestClient,
  repoConfig: Parameters<PullRequestProviderPort["getByNumber"]>[0]["repoConfig"],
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
          catch: asValidationError,
        }),
      ),
    );

const asValidationError = (cause: unknown) =>
  cause instanceof HostValidationError
    ? cause
    : new HostValidationError({ message: cause instanceof Error ? cause.message : String(cause) });
