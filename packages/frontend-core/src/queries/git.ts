import type {
  GitBranch,
  GitCurrentBranch,
  GitComparisonTarget,
  GitHistoryPage,
  GitHistoryPageRequest,
  GitLocalChanges,
  GitTargetBranch,
  GitWorktreeStatus,
  RunnerId,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import {
  hashKey,
  type InfiniteData,
  infiniteQueryOptions,
  type Query,
  type QueryClient,
  type QueryKey,
  type QueryMeta,
  partialMatchKey,
  queryOptions,
} from "@tanstack/react-query";
import "./query-meta";
import { SKIPPED_QUERY_KEY_SEGMENT, skippedQueryOptions } from "./skipped-query";
import { workspaceReadContext } from "./workspace-refresh";
import type { HostClient } from "@openducktor/host-client";
import { connectionHost } from "../connection/client-connection";
import type { WorkspaceCheckoutRef } from "../workspaces/workspace-runner";

type GitCurrentBranchQueryHost = Pick<HostClient, "gitGetCurrentBranch">;
type GitWorktreeStatusQueryHost = Pick<HostClient, "gitGetWorktreeStatus">;

const BRANCH_DATA_STALE_TIME_MS = 60_000;
const WORKTREE_STATUS_STALE_TIME_MS = 0;

/**
 * The checkout part of a Git read key: the branch name, or one value for any detached HEAD.
 * A commit or a rebase step keeps it, so the panel keeps its data while the reads run again.
 * Another branch gets reads of its own.
 */
export const checkoutReadIdentity = (
  branch: GitCurrentBranch | null | undefined,
): string | null => {
  if (!branch) return null;
  if (branch.detached) return "detached";
  return branch.name != null ? `branch:${branch.name}` : null;
};

/** A rebase detaches HEAD and attaches it again, so a detached HEAD continues any checkout. */
const continuesCheckout = (previous: string | null | undefined, next: string | null): boolean =>
  previous === next || previous === "detached" || next === "detached";

/**
 * The query options of a directory read whose key ends with its checkout. A read under a new key
 * that continues the shown checkout, such as a rebase step, keeps the shown result until its own
 * result arrives, so the panel updates in place. Another branch starts without data.
 */
export const continuedCheckoutRead = (queryKey: QueryKey, checkoutIdentity: string | null) => {
  const scope = hashKey(queryKey.slice(0, -1));
  return {
    meta: { checkoutIdentity },
    placeholderData: <T>(
      previous: T | undefined,
      previousQuery: { queryKey: QueryKey; meta: QueryMeta | undefined } | undefined,
    ): T | undefined =>
      previousQuery &&
      hashKey(previousQuery.queryKey.slice(0, -1)) === scope &&
      continuesCheckout(previousQuery.meta?.checkoutIdentity, checkoutIdentity)
        ? previous
        : undefined,
  };
};

/** The Git reads whose key names a working directory, or the repository folder for the branch. */
const GIT_DIRECTORY_READ_KINDS = [
  "comparison-target",
  "current-branch",
  "history",
  "local-changes",
  "worktree-branch",
  "worktree-status",
] as const;
type GitDirectoryReadKind = (typeof GIT_DIRECTORY_READ_KINDS)[number];

/** A review often moves back and forth. Bound only closed diffs so open rows never lose data. */
export function attachGitFilePatchCache(client: QueryClient): void {
  const cache = client.getQueryCache();
  const closed = new Set<Query>();
  cache.subscribe(({ type, query }) => {
    if (type === "removed" || type === "observerAdded") {
      closed.delete(query);
      return;
    }
    if (type !== "observerRemoved" || query.getObserversCount() > 0) return;
    if (!partialMatchKey(query.queryKey, gitQueryKeys.filePatches)) return;
    closed.add(query);
    if (closed.size > 3) {
      const oldest = closed.values().next().value;
      if (oldest) cache.remove(oldest);
    }
  });
}

/**
 * A key that names a directory starts with the prefix of `directory`, so a filter can match the
 * reads of one directory with it.
 */
export const gitQueryKeys = {
  all: ["git"] as const,
  filePatches: ["git", "file-patch"] as const,
  /** The prefix of the reads of one kind for a directory of a checkout. */
  directory: (
    kind: GitDirectoryReadKind,
    { runnerId, workspaceId }: RunnerWorkspaceRef,
    directory: string,
  ) => [...gitQueryKeys.all, kind, runnerId, workspaceId, directory] as const,
  canonicalPath: (runnerId: RunnerId, path: string) =>
    [...gitQueryKeys.all, "canonical-path", runnerId, path] as const,
  branches: ({ runnerId, workspaceId }: RunnerWorkspaceRef) =>
    [...gitQueryKeys.all, "branches", runnerId, workspaceId] as const,
  currentBranch: (checkout: WorkspaceCheckoutRef) =>
    gitQueryKeys.directory("current-branch", checkout, checkout.repoPath),
  worktreeBranch: (checkout: RunnerWorkspaceRef, workingDir: string) =>
    gitQueryKeys.directory("worktree-branch", checkout, workingDir),
  comparisonTarget: (
    checkout: RunnerWorkspaceRef,
    workingDir: string,
    target: GitTargetBranch,
    branchKey: string,
  ) =>
    [
      ...gitQueryKeys.directory("comparison-target", checkout, workingDir),
      target.remote ?? "",
      target.branch,
      branchKey,
    ] as const,
  worktreeStatus: (
    checkout: WorkspaceCheckoutRef,
    targetBranch: string,
    workingDir: string | null,
    branchKey = "",
  ) =>
    [
      ...gitQueryKeys.directory("worktree-status", checkout, workingDir ?? checkout.repoPath),
      targetBranch,
      branchKey,
    ] as const,
  localChanges: (checkout: WorkspaceCheckoutRef, workingDir: string | null, branchKey = "") =>
    [
      ...gitQueryKeys.directory("local-changes", checkout, workingDir ?? checkout.repoPath),
      branchKey,
    ] as const,
  history: (
    checkout: RunnerWorkspaceRef,
    workingDir: string,
    branch: GitCurrentBranch,
    targetReference: string,
  ) =>
    [
      ...gitQueryKeys.directory("history", checkout, workingDir),
      targetReference,
      branch.name ?? "",
      branch.detached,
      branch.revision ?? "",
    ] as const,
};

export const canonicalPathQueryOptions = (runnerId: RunnerId, path: string) =>
  queryOptions({
    queryKey: gitQueryKeys.canonicalPath(runnerId, path),
    queryFn: ({ client }) => connectionHost(client).gitCanonicalizePath(runnerId, path),
    staleTime: 0,
  });

/** The branch list of a checkout, or a skipped read without a checkout. */
export const repoBranchesQueryOptions = (checkout: RunnerWorkspaceRef | null) =>
  checkout === null
    ? skippedQueryOptions<GitBranch[], QueryKey>({
        queryKey: [...gitQueryKeys.all, "branches", SKIPPED_QUERY_KEY_SEGMENT],
        staleTime: BRANCH_DATA_STALE_TIME_MS,
      })
    : queryOptions<GitBranch[], Error, GitBranch[], QueryKey>({
        queryKey: gitQueryKeys.branches(checkout),
        queryFn: ({ client }) => connectionHost(client).gitGetBranches(checkout),
        staleTime: BRANCH_DATA_STALE_TIME_MS,
      });

/** The current branch of the repository folder of a checkout, or a skipped read without one. */
export const currentBranchQueryOptions = (checkout: WorkspaceCheckoutRef | null) =>
  checkout === null
    ? skippedQueryOptions<GitCurrentBranch, QueryKey>({
        queryKey: [...gitQueryKeys.all, "current-branch", SKIPPED_QUERY_KEY_SEGMENT],
        staleTime: BRANCH_DATA_STALE_TIME_MS,
      })
    : queryOptions<GitCurrentBranch, Error, GitCurrentBranch, QueryKey>({
        queryKey: gitQueryKeys.currentBranch(checkout),
        queryFn: ({ client }) =>
          readCurrentBranch(client, { checkout, workingDir: undefined }, connectionHost(client)),
        staleTime: BRANCH_DATA_STALE_TIME_MS,
      });

/** The current branch of a folder of a checkout, or a skipped read without both. */
export const worktreeBranchQueryOptions = (
  checkout: RunnerWorkspaceRef | null,
  workingDir: string | null,
) =>
  checkout === null || workingDir === null
    ? skippedQueryOptions<GitCurrentBranch, QueryKey>({
        queryKey: [...gitQueryKeys.all, "worktree-branch", SKIPPED_QUERY_KEY_SEGMENT],
        staleTime: 0,
      })
    : queryOptions<GitCurrentBranch, Error, GitCurrentBranch, QueryKey>({
        queryKey: gitQueryKeys.worktreeBranch(checkout, workingDir),
        queryFn: ({ client }) =>
          readCurrentBranch(client, { checkout, workingDir }, connectionHost(client)),
        staleTime: 0,
      });

export const gitComparisonTargetQueryOptions = (
  checkout: RunnerWorkspaceRef,
  workingDir: string,
  target: GitTargetBranch,
  branchKey: string,
) =>
  queryOptions<GitComparisonTarget, Error, GitComparisonTarget, QueryKey>({
    queryKey: gitQueryKeys.comparisonTarget(checkout, workingDir, target, branchKey),
    queryFn: ({ client, signal }) => {
      signal.throwIfAborted();
      return connectionHost(client).gitGetComparisonTarget(
        checkout,
        workingDir,
        target,
        workspaceReadContext(client, checkout.runnerId, workingDir),
      );
    },
    staleTime: 0,
  });

/**
 * The Git reads of one working directory: local changes, Branch changes, History, and the
 * comparison check. With `branch`, also the checkout read of the directory.
 */
const gitWorkingDirectoryFilter = (
  checkout: RunnerWorkspaceRef,
  workingDir: string,
  { branch }: { branch: boolean },
) => {
  const kinds: GitDirectoryReadKind[] = [
    "comparison-target",
    "local-changes",
    "history",
    "worktree-status",
  ];
  // The current branch read names the repository folder of the checkout.
  if (branch) kinds.push("worktree-branch", "current-branch");
  const prefixes = kinds.map((kind) => gitQueryKeys.directory(kind, checkout, workingDir));
  return {
    queryKey: gitQueryKeys.all,
    predicate: (query: { queryKey: QueryKey }) =>
      prefixes.some((prefix) => partialMatchKey(query.queryKey, prefix)),
  };
};

export const invalidateGitWorkingDirectoryQueries = async (
  queryClient: QueryClient,
  checkout: RunnerWorkspaceRef,
  workingDir: string,
): Promise<void> => {
  const filter = gitWorkingDirectoryFilter(checkout, workingDir, { branch: false });
  // An old read must not make an invalidated branch snapshot fresh again.
  await queryClient.cancelQueries(filter);
  await queryClient.invalidateQueries({ ...filter, refetchType: "none" });
};

/**
 * Marks the Git reads of a directory stale without reading. A view that shows the directory later
 * reads again. A read that runs now started after the change, so it can finish.
 */
export const markGitWorkingDirectoryStale = (
  queryClient: QueryClient,
  checkout: RunnerWorkspaceRef,
  workingDir: string,
): Promise<void> =>
  queryClient.invalidateQueries({
    ...gitWorkingDirectoryFilter(checkout, workingDir, { branch: false }),
    refetchType: "none",
  });

/**
 * A commit or a rebase step on the same checkout keeps the read keys, so the shown reads read
 * again. A read that started before the change cannot keep its old result: a shown read starts
 * over, and a hidden read stops and reads when it shows. History keys hold the revision, so
 * History reads under its new key by itself.
 */
const refreshCheckoutContent = async (
  queryClient: QueryClient,
  checkout: RunnerWorkspaceRef,
  workingDir: string,
): Promise<void> => {
  const { queryKey, predicate } = gitWorkingDirectoryFilter(checkout, workingDir, {
    branch: false,
  });
  const filter = {
    queryKey,
    predicate: (query: { queryKey: readonly unknown[] }) =>
      query.queryKey[1] !== "history" && predicate(query),
  };
  await queryClient.cancelQueries({ ...filter, type: "inactive" });
  // The branch read returns now. Each view shows its own failed read.
  void queryClient.invalidateQueries({ ...filter, refetchType: "active" });
};

/**
 * Reads the checkout and the Git data of a directory again, for example after an agent turn that
 * the user did not watch. A view that shows the directory reads now, and other views read when
 * they show. The shown data stays until the new results arrive.
 */
export const refreshGitWorkingDirectory = async (
  queryClient: QueryClient,
  checkout: RunnerWorkspaceRef,
  workingDir: string,
): Promise<void> => {
  const filter = gitWorkingDirectoryFilter(checkout, workingDir, { branch: true });
  // A hidden read that started before the change must not mark its old result fresh.
  await queryClient.cancelQueries({ ...filter, type: "inactive" });
  await queryClient.invalidateQueries({ ...filter, refetchType: "active" });
};

/**
 * Reads the Git data of every directory of a workspace again, on each runner. A task operation,
 * such as Reset Implementation, changes the task worktree, other worktrees, and branches. A view
 * that shows one of these directories reads now, and other views read when they show. The shown
 * data stays until the new results arrive.
 */
export const refreshGitWorkspaceQueries = async (
  queryClient: QueryClient,
  workspaceId: string,
): Promise<void> => {
  const kinds: readonly unknown[] = GIT_DIRECTORY_READ_KINDS;
  // A directory read key is [git, kind, runnerId, workspaceId, directory, ...].
  const filter = {
    queryKey: gitQueryKeys.all,
    predicate: ({ queryKey }: { queryKey: QueryKey }) =>
      kinds.includes(queryKey[1]) && queryKey[3] === workspaceId,
  };
  // A hidden read that started before the change must not mark its old result fresh.
  await queryClient.cancelQueries({ ...filter, type: "inactive" });
  await queryClient.invalidateQueries({ ...filter, refetchType: "active" });
};

/** Drop checkout data after the directory is removed, including any reads still in flight. */
export const resetGitWorkingDirectoryQueries = (
  queryClient: QueryClient,
  checkout: RunnerWorkspaceRef,
  workingDir: string,
): Promise<void> =>
  queryClient.resetQueries(gitWorkingDirectoryFilter(checkout, workingDir, { branch: true }));

/** Branch changes: the comparison of the working content with the target. */
export const worktreeStatusQueryOptions = (
  checkout: WorkspaceCheckoutRef,
  targetBranch: string,
  workingDir: string | null,
  branchKey = "",
) =>
  // A plain key type lets a view swap these options for the skipped options.
  queryOptions<GitWorktreeStatus, Error, GitWorktreeStatus, QueryKey>({
    queryKey: gitQueryKeys.worktreeStatus(checkout, targetBranch, workingDir, branchKey),
    queryFn: ({ client }): Promise<GitWorktreeStatus> => {
      const args: Parameters<GitWorktreeStatusQueryHost["gitGetWorktreeStatus"]> = [
        checkout,
        targetBranch,
        "target",
        workingDir ?? undefined,
      ];
      const readContext = workspaceReadContext(
        client,
        checkout.runnerId,
        workingDir ?? checkout.repoPath,
      );
      if (readContext) args.push(readContext);
      return connectionHost(client).gitGetWorktreeStatus(...args);
    },
    staleTime: WORKTREE_STATUS_STALE_TIME_MS,
  });

export const localChangesQueryOptions = (
  checkout: WorkspaceCheckoutRef,
  workingDir: string | null,
  branchKey: string,
) =>
  queryOptions<GitLocalChanges, Error, GitLocalChanges, QueryKey>({
    queryKey: gitQueryKeys.localChanges(checkout, workingDir, branchKey),
    queryFn: ({ client, signal }): Promise<GitLocalChanges> =>
      connectionHost(client).gitGetLocalChanges(
        checkout,
        workingDir ?? undefined,
        workspaceReadContext(client, checkout.runnerId, workingDir ?? checkout.repoPath),
        signal,
      ),
    staleTime: WORKTREE_STATUS_STALE_TIME_MS,
  });

/** A local changes read with no repository. Its key matches no live read. */
export const skippedLocalChangesQueryOptions = () =>
  skippedQueryOptions<GitLocalChanges>({
    queryKey: [...gitQueryKeys.all, "local-changes", SKIPPED_QUERY_KEY_SEGMENT],
    staleTime: Number.POSITIVE_INFINITY,
  });

/** A comparison check without a checkout or folder. Its key matches no live read. */
export const skippedGitComparisonTargetQueryOptions = () =>
  skippedQueryOptions<GitComparisonTarget, QueryKey>({
    queryKey: [...gitQueryKeys.all, "comparison-target", SKIPPED_QUERY_KEY_SEGMENT],
    staleTime: 0,
  });

/** A Branch changes read before the comparison is ready. Its key matches no live read. */
export const skippedWorktreeStatusQueryOptions = () =>
  skippedQueryOptions<GitWorktreeStatus>({
    queryKey: [...gitQueryKeys.all, "worktree-status", SKIPPED_QUERY_KEY_SEGMENT],
    staleTime: Number.POSITIVE_INFINITY,
  });

type GitHistoryPageParam = NonNullable<GitHistoryPageRequest["page"]> | null;

/**
 * True when a History read continues the shown graph: the same directory and target, and the same
 * branch or a detached HEAD on either side. A rebase detaches HEAD from its branch and attaches it
 * again at the end, so its graph updates in place. Another branch starts without rows.
 */
const continuesHistory = (previous: readonly unknown[], next: readonly unknown[]): boolean => {
  // The key ends with the branch name, the detached flag, and the revision.
  const scope = (key: readonly unknown[]) => JSON.stringify(key.slice(0, -3));
  const [previousName, previousDetached] = previous.slice(-3);
  const [nextName, nextDetached] = next.slice(-3);
  return (
    scope(previous) === scope(next) &&
    (previousDetached === true || nextDetached === true || previousName === nextName)
  );
};

/**
 * Each page keeps the tips that the first page read, so rows stay in one graph. A new commit of
 * the branch, or a rebase of it, keeps the shown graph until the new graph loads, so the list
 * updates in place.
 */
export const gitHistoryQueryOptions = (input: {
  repo: RunnerWorkspaceRef;
  workingDir: string;
  checkout: GitCurrentBranch;
  targetReference: string;
}) => {
  const queryKey = gitQueryKeys.history(
    input.repo,
    input.workingDir,
    input.checkout,
    input.targetReference,
  );
  return infiniteQueryOptions<
    GitHistoryPage,
    Error,
    InfiniteData<GitHistoryPage, GitHistoryPageParam>,
    ReturnType<typeof gitQueryKeys.history>,
    GitHistoryPageParam
  >({
    queryKey,
    placeholderData: (previous, previousQuery) =>
      previousQuery && continuesHistory(previousQuery.queryKey, queryKey) ? previous : undefined,
    queryFn: ({ client, pageParam }): Promise<GitHistoryPage> => {
      const request: GitHistoryPageRequest = {
        runnerId: input.repo.runnerId,
        workspaceId: input.repo.workspaceId,
        workingDir: input.workingDir,
        targetReference: input.targetReference,
        expectedBranch: input.checkout,
      };
      if (pageParam) request.page = pageParam;
      return connectionHost(client).gitGetHistoryPage(request);
    },
    initialPageParam: null,
    getNextPageParam: (page): GitHistoryPageParam =>
      page.outcome === "page" && page.nextOffset !== null
        ? {
            currentTip: page.comparison.currentTip,
            targetTip: page.comparison.targetTip,
            offset: page.nextOffset,
          }
        : null,
    staleTime: Number.POSITIVE_INFINITY,
  });
};

/**
 * Reads History again for a directory. A view that shows History reads at once.
 * With `throwOnError`, the result rejects when one of those reads fails.
 */
export const refreshGitHistoryQueries = (
  queryClient: QueryClient,
  checkout: RunnerWorkspaceRef,
  workingDir: string,
  options: { throwOnError: boolean },
): Promise<void> =>
  queryClient.invalidateQueries(
    { queryKey: gitQueryKeys.directory("history", checkout, workingDir) },
    options,
  );

export const loadRepoBranchesFromQuery = (
  queryClient: QueryClient,
  checkout: RunnerWorkspaceRef,
): Promise<GitBranch[]> => queryClient.fetchQuery(repoBranchesQueryOptions(checkout));

export const invalidateRepoBranchesQuery = (
  queryClient: QueryClient,
  checkout: RunnerWorkspaceRef,
): Promise<void> =>
  queryClient.invalidateQueries({
    queryKey: gitQueryKeys.branches(checkout),
    exact: true,
    refetchType: "none",
  });

export const loadCurrentBranchFromQuery = (
  queryClient: QueryClient,
  checkout: WorkspaceCheckoutRef,
): Promise<GitCurrentBranch> => queryClient.fetchQuery(currentBranchQueryOptions(checkout));

export const invalidateCurrentBranchQuery = (
  queryClient: QueryClient,
  checkout: WorkspaceCheckoutRef,
): Promise<void> =>
  queryClient.invalidateQueries({
    queryKey: gitQueryKeys.currentBranch(checkout),
    exact: true,
    refetchType: "none",
  });

/** Reads the branch of the repository folder, or of `workingDir` when it is set. */
async function readCurrentBranch(
  client: QueryClient,
  read:
    | { checkout: WorkspaceCheckoutRef; workingDir: undefined }
    | { checkout: RunnerWorkspaceRef; workingDir: string },
  hostClient: GitCurrentBranchQueryHost,
): Promise<GitCurrentBranch> {
  const { checkout, workingDir } = read;
  const directory = read.workingDir ?? read.checkout.repoPath;
  const key =
    read.workingDir === undefined
      ? gitQueryKeys.currentBranch(read.checkout)
      : gitQueryKeys.worktreeBranch(read.checkout, read.workingDir);
  const before = client.getQueryData<GitCurrentBranch>(key);
  const args: Parameters<GitCurrentBranchQueryHost["gitGetCurrentBranch"]> = [
    { runnerId: checkout.runnerId, workspaceId: checkout.workspaceId },
  ];
  if (workingDir !== undefined) {
    args.push(workingDir);
    // A refresh shares the directory checks of its Git reads on the host.
    const readContext = workspaceReadContext(client, checkout.runnerId, workingDir);
    if (readContext) args.push(readContext);
  }
  const branch = await hostClient.gitGetCurrentBranch(...args);
  if (
    before &&
    (before.name !== branch.name ||
      before.detached !== branch.detached ||
      before.revision !== branch.revision)
  ) {
    const identity = checkoutReadIdentity(branch);
    if (checkoutReadIdentity(before) === identity) {
      await refreshCheckoutContent(client, checkout, directory);
    } else {
      // Another checkout reads under keys of its own when the view shows it.
      await invalidateGitWorkingDirectoryQueries(client, checkout, directory);
      // Reads from an earlier visit to the new checkout predate this change. Without them, the
      // view shows the reads that it continues until its own reads arrive.
      const { queryKey, predicate } = gitWorkingDirectoryFilter(checkout, directory, {
        branch: false,
      });
      client.removeQueries({
        queryKey,
        type: "inactive",
        predicate: (query) => query.meta?.checkoutIdentity === identity && predicate(query),
      });
    }
  }
  return branch;
}
