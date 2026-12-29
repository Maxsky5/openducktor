import {
  type GitProviderRepository,
  PULL_REQUEST_NUMBER_MAX,
  type PullRequestSearchItem,
  type PullRequestSearchQuery,
  type PullRequestsSearchInput,
  type PullRequestsSearchResult,
  type RepositoryGitProviderContext,
  type WorkspaceProviderScope,
} from "@openducktor/contracts";
import { type QueryKey, queryOptions } from "@tanstack/react-query";
import { connectionHost } from "../../connection/client-connection";
import { errorMessage } from "../../lib/errors";
import { workspaceScopeValue } from "../../queries/workspace-scope";
import { pullRequestHealthError } from "../../review/git-provider-health";

/** Where the `#` picker finds pull requests. A task session puts its linked pull request first. */
export type PullRequestPickerSource = {
  workspace: WorkspaceProviderScope;
  taskId?: string | undefined;
};

/**
 * What the `#` picker shows. Only `results` has rows that the user can insert. `pending` shows
 * nothing, so that a fast read does not show a loading row for a moment.
 */
export type PullRequestPickerState =
  | { kind: "pending" }
  | { kind: "loading" }
  | { kind: "results"; items: PullRequestSearchItem[]; recentOnly: boolean }
  | {
      kind: "no_match";
      queryKind: PullRequestSearchQuery["kind"];
      query: string;
      repositoryLabel: string;
      /** True when the search covered only the newest pull requests, so an older one can match. */
      recentOnly: boolean;
    }
  | { kind: "setup_required" }
  | { kind: "provider_unavailable"; reason: string }
  | { kind: "read_failed"; message: string; retry: () => void }
  | { kind: "host_outdated" };

export const PULL_REQUEST_PICKER_TEXT = {
  loading: "Searching pull requests…",
  setupRequired: "Set up a Git provider in Settings to reference pull requests",
  openSettings: "Open Settings",
  retry: "Retry",
  recentOnly: "The search covers recent pull requests only.",
  hostOutdated: "Update OpenDucktor on the host computer to reference pull requests.",
} as const;

/**
 * The search of a `#` query: empty lists the newest pull requests, digits find one number, and
 * other text searches titles. Digits that are no valid number give null: no pull request has it.
 */
export const classifyPullRequestQuery = (query: string): PullRequestSearchQuery | null => {
  if (query.length === 0) return { kind: "recent" };
  if (/^\d+$/u.test(query)) {
    // A number that no pull request can have finds nothing, as an unknown number does.
    const number = Number(query);
    return number >= 1 && number <= PULL_REQUEST_NUMBER_MAX ? { kind: "number", number } : null;
  }
  return { kind: "title", text: query };
};

/** The repository name that the picker shows, such as `acme/app`. */
const pullRequestRepositoryLabel = (repository: GitProviderRepository): string => {
  if ("projectPath" in repository) return repository.projectPath;
  if ("project" in repository) return `${repository.project}/${repository.name}`;
  return `${repository.owner}/${repository.name}`;
};

/** The text of a `no_match` state. */
const pullRequestNoMatchText = (
  state: Extract<PullRequestPickerState, { kind: "no_match" }>,
): string => {
  const text = NO_MATCH_TEXTS[state.queryKind](state);
  return state.recentOnly ? `${text}. ${PULL_REQUEST_PICKER_TEXT.recentOnly}` : text;
};

const NO_MATCH_TEXTS = {
  number: (state) => `No pull request #${state.query} in ${state.repositoryLabel}`,
  title: () => "No matching pull requests",
  recent: (state) => `No pull requests in ${state.repositoryLabel}`,
} satisfies Record<
  PullRequestSearchQuery["kind"],
  (state: Extract<PullRequestPickerState, { kind: "no_match" }>) => string
>;

/** The text of a state without rows, or null for `pending` and `results`. */
export const pullRequestPickerNoticeText = (state: PullRequestPickerState): string | null => {
  switch (state.kind) {
    case "pending":
    case "results":
      return null;
    case "loading":
      return PULL_REQUEST_PICKER_TEXT.loading;
    case "no_match":
      return pullRequestNoMatchText(state);
    case "setup_required":
      return PULL_REQUEST_PICKER_TEXT.setupRequired;
    case "provider_unavailable":
      return state.reason;
    case "read_failed":
      return state.message;
    case "host_outdated":
      return PULL_REQUEST_PICKER_TEXT.hostOutdated;
  }
};

/** The provider of a repository that can search pull requests now, or why it cannot. */
export type PullRequestProviderReadiness =
  | { kind: "ready"; provider: NonNullable<RepositoryGitProviderContext>; repositoryLabel: string }
  | { kind: "setup_required" }
  | { kind: "provider_unavailable"; reason: string };

export const pullRequestProviderReadiness = (
  provider: RepositoryGitProviderContext,
): PullRequestProviderReadiness => {
  const repository = provider?.config.repository;
  if (
    provider === null ||
    repository === undefined ||
    !provider.config.enabled ||
    !provider.descriptor.capabilities.supportsPullRequests
  ) {
    return { kind: "setup_required" };
  }
  const reason = pullRequestHealthError(provider);
  return reason === null
    ? { kind: "ready", provider, repositoryLabel: pullRequestRepositoryLabel(repository) }
    : { kind: "provider_unavailable", reason };
};

/** The parts of a query result that the picker reads. */
type PickerRead<Data> = {
  data: Data | undefined;
  error: Error | null;
  refetch: () => void;
};

const PENDING: PullRequestPickerState = { kind: "pending" };

type FailedRead = Pick<PickerRead<unknown>, "error" | "refetch">;

const readFailed = (prefix: string, read: FailedRead): PullRequestPickerState => ({
  kind: "read_failed",
  message: `${prefix} ${errorMessage(read.error)}`,
  retry: () => read.refetch(),
});

const searchPickerState = (
  query: string,
  repositoryLabel: string,
  searchRead: PickerRead<PullRequestsSearchResult>,
  searchStarted: boolean,
): PullRequestPickerState => {
  const typedQuery = classifyPullRequestQuery(query);
  if (typedQuery === null) {
    return { kind: "no_match", queryKind: "number", query, repositoryLabel, recentOnly: false };
  }
  if (!searchStarted) return PENDING;
  if (searchRead.error) return readFailed("Could not search pull requests.", searchRead);
  const result = searchRead.data;
  if (result === undefined) return PENDING;
  return result.items.length === 0
    ? {
        kind: "no_match",
        queryKind: typedQuery.kind,
        query,
        repositoryLabel,
        recentOnly: result.recentOnly,
      }
    : { kind: "results", items: result.items, recentOnly: result.recentOnly };
};

/**
 * The picker state of a host that can search pull requests. `searchStarted` is false while the
 * typed query waits for its debounce, so a state never belongs to an older query.
 */
export const pullRequestPickerState = ({
  query,
  providerRead,
  readiness,
  searchRead,
  searchStarted,
}: {
  query: string;
  /** The read of the provider context. Its data comes in as `readiness`. */
  providerRead: FailedRead;
  /** The readiness of the provider context, or null before it arrives. */
  readiness: PullRequestProviderReadiness | null;
  searchRead: PickerRead<PullRequestsSearchResult>;
  searchStarted: boolean;
}): PullRequestPickerState => {
  if (providerRead.error) return readFailed("Could not read the Git provider.", providerRead);
  if (readiness === null) return PENDING;
  if (readiness.kind !== "ready") return readiness;
  return searchPickerState(query, readiness.repositoryLabel, searchRead, searchStarted);
};

export const pullRequestSearchQueryKeys = {
  all: ["repository-pull-request-search"] as const,
};

/** The read of one search. A key holds the provider and repository, so a settings change reads again. */
export const pullRequestSearchQueryOptions = ({
  source,
  provider,
  query,
}: {
  source: PullRequestPickerSource;
  provider: NonNullable<RepositoryGitProviderContext>;
  query: PullRequestSearchQuery;
}) => {
  // In a task session, the newest pull requests start with the one linked to the task.
  const sentQuery: PullRequestSearchQuery =
    query.kind === "recent" && source.taskId !== undefined
      ? { kind: "recent", taskId: source.taskId }
      : query;
  const input: PullRequestsSearchInput = {
    ...workspaceScopeValue(source.workspace),
    ...(source.workspace.targetRunnerId && { targetRunnerId: source.workspace.targetRunnerId }),
    query: sentQuery,
  };
  return queryOptions<PullRequestsSearchResult, Error, PullRequestsSearchResult, QueryKey>({
    queryKey: [
      ...pullRequestSearchQueryKeys.all,
      workspaceScopeValue(source.workspace),
      ...(source.workspace.targetRunnerId ? [source.workspace.targetRunnerId] : []),
      provider.config.id,
      provider.config.repository,
      sentQuery,
    ],
    queryFn: ({ client, signal }) => connectionHost(client).repoPullRequestsSearch(input, signal),
    staleTime: 30_000,
  });
};
