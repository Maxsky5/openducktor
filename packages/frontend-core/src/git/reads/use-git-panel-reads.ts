import type { GitLocalChanges } from "@openducktor/contracts";
import { hashKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  continuedCheckoutRead,
  localChangesQueryOptions,
  markGitWorkingDirectoryStale,
  refreshGitHistoryQueries,
  skippedLocalChangesQueryOptions,
  skippedWorktreeStatusQueryOptions,
  worktreeStatusQueryOptions,
} from "../../queries/git";
import { errorMessage } from "../../lib/errors";
import type { DiffScope, DiffScopeState } from "../contracts";
import { toLocalScopeSnapshot, toScopeSnapshot } from "../model/normalization";
import { createEmptyScopeState, toFailedScopeState } from "../model/scope-state";
import type { WorkspaceCheckoutRef } from "../../workspaces/workspace-runner";

export type GitPanelReadsInput = {
  /** The checkout to read, a stable object, or null while reads cannot start. */
  checkout: WorkspaceCheckoutRef | null;
  workingDir: string | null;
  /** The checked comparison reference. Branch changes read only after the comparison is ready. */
  comparisonReference: string | null;
  /** The checkout identity, so each checkout keeps its own cache entries. */
  cacheKey: string;
  /** The checkout that the reads show. A rebase step continues the shown reads. */
  checkoutIdentity: string | null;
  enabled: boolean;
};

/** The reads of one Git context. Each action reads the keys of the render that made it. */
export type GitPanelReads = {
  scopeStatesByScope: Record<DiffScope, DiffScopeState>;
  loadedScopesByScope: Record<DiffScope, boolean>;
  /** True during a first read, and during a read that a refresh or a Git action asked for. */
  isLoading: boolean;
  /** Reads local changes again. Rejects when the read fails. */
  readLocal: () => Promise<void>;
  /**
   * Reads Branch changes and the shown History again. Rejects when Branch changes fail to read,
   * and also when History fails with `reject`.
   */
  readComparison: (historyFailure: "reject" | "show") => Promise<void>;
  /** Reads every shown read again. Each view shows its own failure. */
  readInBackground: () => Promise<void>;
  /**
   * Marks the reads of the directory stale without reading. A refresh that cannot read the
   * hidden or changed view uses it, so the next view of the directory reads again.
   */
  markStale: () => Promise<void>;
  /**
   * Shows the local changes that a Git change returned, and reads Branch changes again in the
   * background, because the index can change how they list a file.
   */
  applyLocalChanges: (changes: GitLocalChanges) => Promise<void>;
};

const NO_COMPARISON = createEmptyScopeState();

const toScopeState = (data: DiffScopeState | undefined, error: Error | null): DiffScopeState => {
  const state = data ?? createEmptyScopeState();
  return error ? toFailedScopeState(state, errorMessage(error)) : state;
};

/**
 * Observes the local changes and Branch changes of one Git context. Query keeps each context in
 * its own cache entries, so a late read cannot enter another view, and a return to a context
 * shows its cached result without a new read.
 */
export function useGitPanelReads({
  checkout,
  workingDir,
  comparisonReference,
  cacheKey,
  checkoutIdentity,
  enabled,
}: GitPanelReadsInput): GitPanelReads {
  const queryClient = useQueryClient();
  const canRead = enabled && checkout !== null;
  const hasComparison = checkout !== null && comparisonReference !== null;
  const comparisonReady = canRead && hasComparison;
  // A hidden view keeps its keys, so its cached data and late results stay in view. Stable keys
  // keep the read callbacks below stable.
  const localOptions = useMemo(
    () =>
      checkout !== null
        ? localChangesQueryOptions(checkout, workingDir, cacheKey)
        : skippedLocalChangesQueryOptions(),
    [cacheKey, checkout, workingDir],
  );
  const comparisonOptions = useMemo(
    () =>
      checkout !== null && comparisonReference !== null
        ? worktreeStatusQueryOptions(checkout, comparisonReference, workingDir, cacheKey)
        : skippedWorktreeStatusQueryOptions(),
    [cacheKey, comparisonReference, checkout, workingDir],
  );
  // A refresh or a Git action reads again. Opening a view reuses the cached result.
  const local = useQuery({
    ...localOptions,
    ...continuedCheckoutRead(localOptions.queryKey, checkoutIdentity),
    select: toLocalScopeSnapshot,
    staleTime: Number.POSITIVE_INFINITY,
    enabled: canRead,
  });
  const comparison = useQuery({
    ...comparisonOptions,
    ...continuedCheckoutRead(comparisonOptions.queryKey, checkoutIdentity),
    select: toScopeSnapshot,
    staleTime: Number.POSITIVE_INFINITY,
    enabled: comparisonReady,
  });
  const localKey = localOptions.queryKey;
  const comparisonKey = comparisonOptions.queryKey;
  useCancelReadOnExit(hashKey(localKey));
  useCancelReadOnExit(hashKey(comparisonKey));
  const [foregroundReads, setForegroundReads] = useState(0);
  const inForeground = useCallback(async (read: Promise<unknown>): Promise<void> => {
    setForegroundReads((count) => count + 1);
    try {
      await read;
    } finally {
      setForegroundReads((count) => count - 1);
    }
  }, []);
  const canReadRef = useRef(canRead);
  const comparisonReadyRef = useRef(comparisonReady);
  useLayoutEffect(() => {
    canReadRef.current = canRead;
    comparisonReadyRef.current = comparisonReady;
  }, [canRead, comparisonReady]);
  const historyDirectory = workingDir ?? checkout?.repoPath ?? null;
  const readLocal = useCallback(async (): Promise<void> => {
    if (!canReadRef.current) return;
    await inForeground(
      queryClient.refetchQueries(
        { queryKey: localKey, exact: true, type: "active" },
        { throwOnError: true },
      ),
    );
  }, [inForeground, localKey, queryClient]);
  const readComparison = useCallback(
    async (historyFailure: "reject" | "show"): Promise<void> => {
      if (!comparisonReadyRef.current || checkout === null || historyDirectory === null) return;
      await inForeground(
        Promise.all([
          queryClient.refetchQueries(
            { queryKey: comparisonKey, exact: true, type: "active" },
            { throwOnError: true },
          ),
          refreshGitHistoryQueries(queryClient, checkout, historyDirectory, {
            throwOnError: historyFailure === "reject",
          }),
        ]),
      );
    },
    [checkout, comparisonKey, historyDirectory, inForeground, queryClient],
  );
  const readInBackground = useCallback(async (): Promise<void> => {
    if (!canReadRef.current || checkout === null || historyDirectory === null) return;
    // A scheduled fetch can move the target, so History reads again too.
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: localKey, exact: true }),
      comparisonReadyRef.current &&
        queryClient.invalidateQueries({ queryKey: comparisonKey, exact: true }),
      refreshGitHistoryQueries(queryClient, checkout, historyDirectory, { throwOnError: false }),
    ]);
  }, [checkout, comparisonKey, historyDirectory, localKey, queryClient]);
  const markStale = useCallback(async (): Promise<void> => {
    if (checkout === null || historyDirectory === null) return;
    await markGitWorkingDirectoryStale(queryClient, checkout, historyDirectory);
  }, [checkout, historyDirectory, queryClient]);
  const applyLocalChanges = useCallback(
    async (changes: GitLocalChanges): Promise<void> => {
      if (checkout === null) return;
      // A read that started before the change must not replace the newer result.
      await queryClient.cancelQueries({ queryKey: localKey, exact: true });
      queryClient.setQueryData(localKey, changes);
      if (!hasComparison) return;
      // Branch changes show their own failed read, so this read does not delay the next change.
      void queryClient.invalidateQueries({ queryKey: comparisonKey, exact: true });
    },
    [checkout, comparisonKey, hasComparison, localKey, queryClient],
  );
  const scopeStatesByScope = useMemo(
    () => ({
      uncommitted: toScopeState(local.data, local.error),
      target: hasComparison ? toScopeState(comparison.data, comparison.error) : NO_COMPARISON,
    }),
    [comparison.data, comparison.error, hasComparison, local.data, local.error],
  );
  const localLoaded = local.data !== undefined || local.isError;
  const comparisonLoaded = hasComparison && (comparison.data !== undefined || comparison.isError);
  const loadedScopesByScope = useMemo(
    () => ({ uncommitted: localLoaded, target: comparisonLoaded }),
    [comparisonLoaded, localLoaded],
  );
  const isLoading = foregroundReads > 0 || (canRead && local.isPending);
  return useMemo(
    () => ({
      scopeStatesByScope,
      loadedScopesByScope,
      isLoading,
      readLocal,
      readComparison,
      readInBackground,
      markStale,
      applyLocalChanges,
    }),
    [
      applyLocalChanges,
      isLoading,
      loadedScopesByScope,
      markStale,
      readComparison,
      readInBackground,
      readLocal,
      scopeStatesByScope,
    ],
  );
}

/**
 * Stops an unfinished read when its context or view ends, so a later visit cannot join an old
 * read. Hiding the view keeps the read, so its result still reaches the cache.
 */
function useCancelReadOnExit(queryHash: string): void {
  const queryClient = useQueryClient();
  useLayoutEffect(() => {
    return () => {
      void queryClient.cancelQueries({ predicate: (query) => query.queryHash === queryHash });
    };
  }, [queryClient, queryHash]);
}
