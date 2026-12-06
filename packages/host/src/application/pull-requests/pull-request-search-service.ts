import {
  PULL_REQUEST_SEARCH_LIMIT,
  type PullRequest,
  type PullRequestsSearchInput,
  type PullRequestsSearchResult,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type {
  GitProviderCapabilityError,
  GitProviderRepositoryError,
  GitProviderResolutionError,
} from "../../ports/git-provider-errors";
import type { TaskReader, TaskStoreError } from "../../ports/task-repository-ports";
import type { GitProviderResolver } from "../git/git-provider-resolver";
import { getScopedRepoConfig } from "../workspaces/scoped-repo-config";
import type {
  WorkspaceSettingsError,
  WorkspaceSettingsService,
} from "../workspaces/workspace-settings-service";

type PullRequestSearchServiceError =
  | HostError
  | GitProviderCapabilityError
  | GitProviderRepositoryError
  | GitProviderResolutionError
  | TaskStoreError
  | WorkspaceSettingsError;

export type PullRequestSearchService = {
  search(
    input: PullRequestsSearchInput,
  ): Effect.Effect<PullRequestsSearchResult, PullRequestSearchServiceError>;
};

export const createPullRequestSearchService = ({
  resolver,
  taskReader,
  workspaceSettingsService,
}: {
  resolver: GitProviderResolver;
  taskReader: Pick<TaskReader, "getTask">;
  workspaceSettingsService: Pick<WorkspaceSettingsService, "getRepoConfig">;
}): PullRequestSearchService => ({
  search(input) {
    return Effect.gen(function* () {
      const repoConfig = yield* getScopedRepoConfig(workspaceSettingsService, input);
      const provider = yield* resolver.resolve(repoConfig);
      const pullRequests = yield* provider.pullRequests();
      const search = (query: PullRequestsSearchInput["query"]) =>
        pullRequests.search({ repoConfig, query });
      const { query } = input;
      if (query.kind !== "recent" || query.taskId === undefined) return yield* search(query);

      const [recent, task] = yield* Effect.all(
        [
          search({ kind: "recent" }),
          taskReader.getTask({
            workspaceId: input.workspaceId,
            repoPath: repoConfig.repoPath,
            taskId: query.taskId,
          }),
        ],
        { concurrency: 2 },
      );
      const linked: PullRequest | undefined =
        task.pullRequest?.providerId === pullRequests.providerId ? task.pullRequest : undefined;
      if (linked === undefined) return recent;

      // The linked pull request is often among the newest ones. Only an older one needs its own
      // read. A pull request with the same number in another repository has another URL.
      const isLinked = (item: PullRequestsSearchResult["items"][number]) => item.url === linked.url;
      const linkedItem =
        recent.items.find(isLinked) ??
        (yield* search({ kind: "number", number: linked.number })).items.find(isLinked);
      if (linkedItem === undefined) return recent;
      return {
        items: [linkedItem, ...recent.items.filter((item) => item.url !== linkedItem.url)].slice(
          0,
          PULL_REQUEST_SEARCH_LIMIT,
        ),
        recentOnly: recent.recentOnly,
      };
    });
  },
});
