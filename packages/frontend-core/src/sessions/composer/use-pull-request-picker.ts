import {
  type PullRequestsSearchResult,
  REMOTE_PULL_REQUEST_SEARCH_CAPABILITY,
  type RepositoryGitProviderContext,
} from "@openducktor/contracts";
import { type Query, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useHostCapability } from "../../connection/use-host-capability";
import {
  REPOSITORY_GIT_PROVIDER_CONTEXT_STALE_TIME_MS,
  repositoryGitProviderContextQueryOptionsOrSkip,
} from "../../queries/git-provider-context";
import { SKIPPED_QUERY_KEY_SEGMENT, skippedQueryOptions } from "../../queries/skipped-query";
import {
  classifyPullRequestQuery,
  type PullRequestPickerSource,
  type PullRequestPickerState,
  type PullRequestProviderReadiness,
  pullRequestPickerState,
  pullRequestProviderReadiness,
  pullRequestSearchQueryKeys,
  pullRequestSearchQueryOptions,
} from "./pull-request-picker";

// Each search starts a provider request, so a short pause in typing does not start one.
const SEARCH_DEBOUNCE_MS = 250;
/** The file search menu waits as long before it shows its loading row. */
const LOADING_ROW_DELAY_MS = 500;

/**
 * The query once it has not changed for the debounce time, or null while the user types. The
 * empty query of the newest pull requests does not wait.
 */
const useSettledQuery = (query: string | null): string | null => {
  const [debouncedQuery, setDebouncedQuery] = useState(query);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);
  return debouncedQuery === query || query === "" ? query : null;
};

/**
 * Shows `pending` as the loading row after a delay from the open of the picker. After the picker
 * has shown a state, a new query shows the loading row at once, so that the picker does not close
 * and open again while the user types.
 */
const useLoadingRow = (state: PullRequestPickerState | null): PullRequestPickerState | null => {
  const active = state !== null;
  const [loadingRowVisible, setLoadingRowVisible] = useState(false);
  useEffect(() => {
    if (!active) {
      setLoadingRowVisible(false);
      return;
    }
    const timer = setTimeout(() => setLoadingRowVisible(true), LOADING_ROW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [active]);

  if (state === null || state.kind !== "pending") {
    if (active && !loadingRowVisible) setLoadingRowVisible(true);
    return state;
  }
  return loadingRowVisible ? { kind: "loading" } : state;
};

/** The search read of the settled query, once the provider can search pull requests. */
const useSearchRead = (
  source: PullRequestPickerSource | null,
  readiness: PullRequestProviderReadiness | null,
  settledQuery: string | null,
) => {
  const provider = readiness?.kind === "ready" ? readiness.provider : null;
  const searchQuery = settledQuery === null ? null : classifyPullRequestQuery(settledQuery);
  const searchRead = useQuery(
    source !== null && provider !== null && searchQuery !== null
      ? pullRequestSearchQueryOptions({ source, provider, query: searchQuery })
      : skippedQueryOptions<PullRequestsSearchResult>({
          queryKey: [...pullRequestSearchQueryKeys.all, SKIPPED_QUERY_KEY_SEGMENT],
          staleTime: Number.POSITIVE_INFINITY,
        }),
  );
  return { searchRead, searchStarted: searchQuery !== null };
};

const readinessOf = (
  context: RepositoryGitProviderContext | undefined,
): PullRequestProviderReadiness | null =>
  context === undefined ? null : pullRequestProviderReadiness(context);

/**
 * The state of the `#` pull request picker for the query after `#`, or null while no `#` trigger
 * is active. Typing never waits for the provider, and the state always belongs to `query`.
 */
export const usePullRequestPicker = (
  source: PullRequestPickerSource | null,
  query: string | null,
): PullRequestPickerState | null => {
  const hostCanSearch = useHostCapability(REMOTE_PULL_REQUEST_SEARCH_CAPABILITY);
  const activeSource = query === null ? null : source;
  const providerQuery = useQuery({
    ...repositoryGitProviderContextQueryOptionsOrSkip(
      hostCanSearch ? (activeSource?.workspace ?? null) : null,
    ),
    // The provider check starts processes and a network request, so a ready provider is not
    // checked again at each `#`. A search reports a provider that broke since, and a settings
    // change reads the context again.
    staleTime: (contextQuery: Query<RepositoryGitProviderContext, Error>) =>
      readinessOf(contextQuery.state.data)?.kind === "ready"
        ? Number.POSITIVE_INFINITY
        : REPOSITORY_GIT_PROVIDER_CONTEXT_STALE_TIME_MS,
  });
  const readiness = readinessOf(providerQuery.data);
  const { searchRead, searchStarted } = useSearchRead(
    activeSource,
    readiness,
    useSettledQuery(query),
  );

  let state: PullRequestPickerState | null = null;
  if (activeSource !== null && query !== null) {
    state = hostCanSearch
      ? pullRequestPickerState({
          query,
          providerRead: providerQuery,
          readiness,
          searchRead,
          searchStarted,
        })
      : { kind: "host_outdated" };
  }
  return useLoadingRow(state);
};
