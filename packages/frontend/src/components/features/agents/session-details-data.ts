import type {
  CommitsAheadBehind,
  GitCurrentBranch,
  GitFileDiff,
  GitLocalChanges,
  GitWorktreeStatus,
  RuntimeKind,
  RuntimeProfileId,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import type { DiffDataState } from "@openducktor/frontend-core/git/contracts";
import { gitQueryKeys } from "@openducktor/frontend-core/queries/git";
import {
  type CachedRuntimeCatalog,
  resolveRuntimeModelCatalogSurface,
  runtimeCatalogQueryKeys,
} from "@openducktor/frontend-core/queries/runtime-catalog";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { notifyManager, type Query, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import type { SessionPanelsModel } from "@/features/session-panels";

export type SessionDetailsGitSummary = {
  readonly branch: string | null;
  readonly targetBranch: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly additions: number;
  readonly deletions: number;
  readonly fileCount: number;
  readonly scopeLabel: string | null;
  readonly hasDiffStats: boolean;
};

export type SessionDetailsSubagentItem = {
  readonly id: string;
  readonly label: string;
  readonly status: "running" | "completed" | "error";
  readonly durationLabel: string | null;
};

const sumFileDiffStats = (fileDiffs: readonly GitFileDiff[]) => {
  let additions = 0;
  let deletions = 0;
  for (const diff of fileDiffs) {
    additions += diff.additions;
    deletions += diff.deletions;
  }
  return { additions, deletions, fileCount: fileDiffs.length };
};

const sumLocalChanges = (localChanges: GitLocalChanges) => {
  const paths = new Set<string>();
  let additions = 0;
  let deletions = 0;
  const groups = [
    localChanges.staged.fileDiffs,
    localChanges.unstaged.fileDiffs,
    localChanges.conflicted.fileDiffs,
  ];
  for (const diffs of groups) {
    for (const diff of diffs) {
      additions += diff.additions;
      deletions += diff.deletions;
      paths.add(diff.file);
    }
  }
  return {
    additions,
    deletions,
    fileCount: Math.max(paths.size, localChanges.fileStatuses.length),
  };
};

const formatAheadBehind = (targetAheadBehind: CommitsAheadBehind | null | undefined) => ({
  ahead: targetAheadBehind?.ahead ?? 0,
  behind: targetAheadBehind?.behind ?? 0,
});

const formatShortGitRef = (ref: string | null | undefined): string | null => {
  if (!ref) return null;
  const trimmed = ref.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("refs/remotes/")) return trimmed.slice("refs/remotes/".length);
  if (trimmed.startsWith("refs/heads/")) return trimmed.slice("refs/heads/".length);
  return trimmed;
};

const normalizeBranchLabel = (branch: GitCurrentBranch | null | undefined): string | null => {
  if (!branch) return null;
  if (branch.name) return formatShortGitRef(branch.name);
  if (branch.detached && branch.revision) return branch.revision.slice(0, 7);
  if (branch.detached) return "HEAD (detached)";
  return null;
};

/** Summarizes Agent Studio's live DiffDataState for the Session Details overlay. */
export const summarizeDiffData = (
  diffData: DiffDataState | null | undefined,
): SessionDetailsGitSummary | null => {
  if (!diffData) return null;
  const targetLoaded = diffData.loadedScopesByScope.target;
  const uncommittedLoaded = diffData.loadedScopesByScope.uncommitted;
  const targetState = diffData.scopeStatesByScope.target;
  const uncommittedState = diffData.scopeStatesByScope.uncommitted;
  const branch = formatShortGitRef(diffData.branch) ?? normalizeBranchLabel(diffData.checkout);
  const targetBranch = formatShortGitRef(diffData.targetBranch);
  const { ahead, behind } = formatAheadBehind(diffData.commitsAheadBehind);

  if (targetLoaded && !targetState.error) {
    const stats = sumFileDiffStats(targetState.fileDiffs);
    return {
      branch,
      targetBranch,
      ahead,
      behind,
      ...stats,
      scopeLabel: targetBranch ? `vs ${targetBranch}` : "branch",
      hasDiffStats: true,
    };
  }
  if (uncommittedLoaded && !uncommittedState.error) {
    const stats = uncommittedState.localChanges
      ? sumLocalChanges(uncommittedState.localChanges)
      : sumFileDiffStats(uncommittedState.fileDiffs);
    return {
      branch,
      targetBranch,
      ahead,
      behind,
      ...stats,
      scopeLabel: "uncommitted",
      hasDiffStats: true,
    };
  }
  if (!branch) return null;
  return {
    branch,
    targetBranch,
    ahead,
    behind,
    additions: 0,
    deletions: 0,
    fileCount: diffData.uncommittedFileCount,
    scopeLabel: null,
    hasDiffStats: false,
  };
};

const pickFreshestQueryData = <TData>(
  queryClient: QueryClient,
  queries: readonly Query[],
): TData | null => {
  let freshest: { data: TData; updatedAt: number } | null = null;
  for (const query of queries) {
    const data = queryClient.getQueryData<TData>(query.queryKey);
    if (data === undefined) continue;
    if (!freshest || query.state.dataUpdatedAt >= freshest.updatedAt) {
      freshest = { data, updatedAt: query.state.dataUpdatedAt };
    }
  }
  return freshest ? freshest.data : null;
};

const readCachedGitSummary = ({
  queryClient,
  checkout,
  workingDirectory,
  fallbackBranch,
}: {
  queryClient: QueryClient;
  checkout: WorkspaceCheckoutRef;
  workingDirectory: string;
  fallbackBranch: string | null;
}): SessionDetailsGitSummary | null => {
  const isRepoRoot = workingDirectory === checkout.repoPath;
  const cache = queryClient.getQueryCache();

  const status = pickFreshestQueryData<GitWorktreeStatus>(
    queryClient,
    cache.findAll({
      queryKey: gitQueryKeys.directory("worktree-status", checkout, workingDirectory),
    }),
  );

  if (status) {
    const stats = sumFileDiffStats(status.fileDiffs);
    const targetBranch = formatShortGitRef(status.snapshot.targetBranch);
    return {
      branch: normalizeBranchLabel(status.currentBranch) ?? formatShortGitRef(fallbackBranch),
      targetBranch,
      ahead: status.targetAheadBehind.ahead,
      behind: status.targetAheadBehind.behind,
      ...stats,
      scopeLabel: targetBranch ? `vs ${targetBranch}` : "branch",
      hasDiffStats: true,
    };
  }

  const localChanges = pickFreshestQueryData<GitLocalChanges>(
    queryClient,
    cache.findAll({
      queryKey: gitQueryKeys.directory("local-changes", checkout, workingDirectory),
    }),
  );

  if (localChanges) {
    const stats = sumLocalChanges(localChanges);
    const upstream =
      localChanges.upstreamAheadBehind.outcome === "tracking"
        ? {
            ahead: localChanges.upstreamAheadBehind.ahead,
            behind: localChanges.upstreamAheadBehind.behind,
          }
        : localChanges.upstreamAheadBehind.outcome === "untracked"
          ? { ahead: localChanges.upstreamAheadBehind.ahead, behind: 0 }
          : { ahead: 0, behind: 0 };
    return {
      branch: normalizeBranchLabel(localChanges.currentBranch) ?? fallbackBranch,
      targetBranch: null,
      ahead: upstream.ahead,
      behind: upstream.behind,
      ...stats,
      scopeLabel: "uncommitted",
      hasDiffStats: true,
    };
  }

  const currentBranch = pickFreshestQueryData<GitCurrentBranch>(queryClient, [
    ...cache.findAll({ queryKey: gitQueryKeys.worktreeBranch(checkout, workingDirectory) }),
    ...(isRepoRoot ? cache.findAll({ queryKey: gitQueryKeys.currentBranch(checkout) }) : []),
  ]);

  const branch = normalizeBranchLabel(currentBranch) ?? fallbackBranch;
  if (!branch) return null;
  return {
    branch,
    targetBranch: null,
    ahead: 0,
    behind: 0,
    additions: 0,
    deletions: 0,
    fileCount: 0,
    scopeLabel: null,
    hasDiffStats: false,
  };
};

const gitSummariesEqual = (
  left: SessionDetailsGitSummary | null,
  right: SessionDetailsGitSummary | null,
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.branch === right.branch &&
    left.targetBranch === right.targetBranch &&
    left.ahead === right.ahead &&
    left.behind === right.behind &&
    left.additions === right.additions &&
    left.deletions === right.deletions &&
    left.fileCount === right.fileCount &&
    left.scopeLabel === right.scopeLabel &&
    left.hasDiffStats === right.hasDiffStats
  );
};

/**
 * Reads live Git branch, sync, and +/- diff stats from the existing TanStack Query cache
 * populated by the session tools panel, without triggering extra host RPCs.
 */
export const useCachedSessionGitSummary = ({
  checkout,
  workingDirectory,
  fallbackBranch = null,
}: {
  /** The checkout of the workspace, or null when the workspace has no checkout. */
  checkout: WorkspaceCheckoutRef | null;
  workingDirectory: string | null;
  fallbackBranch?: string | null | undefined;
}): SessionDetailsGitSummary | null => {
  const queryClient = useQueryClient();
  const read = useCallback(
    (): SessionDetailsGitSummary | null =>
      checkout && workingDirectory
        ? readCachedGitSummary({ queryClient, checkout, workingDirectory, fallbackBranch })
        : null,
    [checkout, fallbackBranch, queryClient, workingDirectory],
  );
  const [summary, setSummary] = useState<SessionDetailsGitSummary | null>(read);

  useEffect(() => {
    const sync = (): void => {
      const next = read();
      setSummary((previous) => (gitSummariesEqual(previous, next) ? previous : next));
    };
    sync();
    if (!checkout || !workingDirectory) return;
    // A query that another component adds while it renders notifies the cache at once. The batched
    // call runs after that render, as the listeners of `useQuery` do. A call that runs after the
    // cleanup does nothing, because it reads the old working directory.
    // Only git query events schedule the call, so the other events, such as the options update
    // of each `useQuery` render, schedule nothing.
    let isSubscribed = true;
    const scheduleSync = notifyManager.batchCalls(() => {
      if (isSubscribed) sync();
    });
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.query.queryKey[0] === gitQueryKeys.all[0]) scheduleSync();
    });
    return () => {
      isSubscribed = false;
      unsubscribe();
    };
  }, [checkout, queryClient, read, workingDirectory]);

  return summary;
};

/**
 * Reads the cached runtime model catalog without triggering a new host read,
 * giving the Session Details overlay access to contextWindow and human-readable model names.
 */
export const useCachedRuntimeModelCatalog = ({
  runnerId,
  workspaceId,
  runtimeKind,
  runtimeProfileId,
  workingDirectory,
}: {
  runnerId: string;
  workspaceId: string;
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
  workingDirectory: string | null;
}): AgentModelCatalog | null => {
  const queryClient = useQueryClient();
  const [catalog, setCatalog] = useState<AgentModelCatalog | null>(() => {
    if (!workingDirectory) return null;
    const cached = queryClient.getQueryData<CachedRuntimeCatalog>(
      runtimeCatalogQueryKeys.catalog({
        runnerId,
        workspaceId,
        runtimeKind,
        runtimeProfileId,
        workingDirectory,
      }),
    );
    return resolveRuntimeModelCatalogSurface(cached?.models, null).catalog;
  });

  useEffect(() => {
    if (!workingDirectory) {
      setCatalog(null);
      return;
    }
    const key = runtimeCatalogQueryKeys.catalog({
      runnerId,
      workspaceId,
      runtimeKind,
      runtimeProfileId,
      workingDirectory,
    });
    const sync = (): void => {
      const cached = queryClient.getQueryData<CachedRuntimeCatalog>(key);
      const next = resolveRuntimeModelCatalogSurface(cached?.models, null).catalog;
      setCatalog((previous) => (previous === next ? previous : next));
    };
    sync();
    // A chat that adds a catalog query while it renders notifies the cache at once. The batched
    // call runs after that render. A call that runs after the cleanup does nothing.
    let isSubscribed = true;
    const unsubscribe = queryClient.getQueryCache().subscribe(
      notifyManager.batchCalls((event) => {
        if (isSubscribed && event.query.queryKey[0] === runtimeCatalogQueryKeys.all[0]) {
          sync();
        }
      }),
    );
    return () => {
      isSubscribed = false;
      unsubscribe();
    };
  }, [queryClient, runnerId, runtimeKind, runtimeProfileId, workingDirectory, workspaceId]);

  return catalog;
};

const formatDurationMs = (durationMs: number): string => {
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
};

/** Extracts compact subagent runs from a session's transcript messages. */
export const extractSessionSubagents = (
  messages: readonly AgentChatMessage[] | undefined,
): SessionDetailsSubagentItem[] => {
  if (!messages || messages.length === 0) return [];
  const byKey = new Map<string, SessionDetailsSubagentItem>();
  for (const message of messages) {
    if (message.meta?.kind !== "subagent") continue;
    const key = message.meta.correlationKey || message.meta.partId || message.id;
    const label = message.meta.description?.trim() || message.meta.agent?.trim() || "Subagent";
    const status =
      message.meta.status === "running"
        ? "running"
        : message.meta.status === "error"
          ? "error"
          : "completed";
    const durationLabel =
      message.meta.startedAtMs !== undefined &&
      message.meta.endedAtMs !== undefined &&
      message.meta.endedAtMs >= message.meta.startedAtMs
        ? formatDurationMs(message.meta.endedAtMs - message.meta.startedAtMs)
        : null;
    byKey.set(key, { id: key, label, status, durationLabel });
  }
  return Array.from(byKey.values()).reverse();
};

/** Opens and selects the Diffs tab in the session's right panel. */
export const openSessionDiffsPanel = (panels: SessionPanelsModel): void => {
  const existing = panels.right.tabs.find((tab) => tab.kind === "diffs");
  if (existing) {
    panels.right.onSelect(existing.id);
  } else {
    panels.right.onPick("diffs");
  }
  if (!panels.right.isVisible) {
    panels.rightToggle?.onToggle();
  }
};
