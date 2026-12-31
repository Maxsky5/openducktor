import type { GitBranch, GitCurrentBranch } from "@openducktor/contracts";
import { runnerWorkspaceKey } from "@openducktor/core";
import { CancelledError, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef } from "react";
import { toast } from "sonner";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useAsyncActivityTracker } from "@openducktor/frontend-core/lib/use-async-activity-tracker";
import {
  filesystemQueryKeys,
  refreshWorkspaceFileQueries,
} from "@openducktor/frontend-core/queries/filesystem";
import {
  currentBranchQueryOptions,
  gitQueryKeys,
  invalidateCurrentBranchQuery,
  invalidateGitWorkingDirectoryQueries,
  invalidateRepoBranchesQuery,
  loadRepoBranchesFromQuery,
  repoBranchesQueryOptions,
} from "@openducktor/frontend-core/queries/git";
import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import {
  WorkspaceCheckoutMissingError,
  type WorkspaceCheckoutRef,
} from "@openducktor/frontend-core/workspaces/workspace-runner";
import type { ActiveWorkspace } from "@/types/state-slices";
import { shouldSkipBranchSwitch } from "./workspace-operations-model";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";

type UseWorkspaceBranchOperationsArgs = {
  activeWorkspace: Pick<ActiveWorkspace, "workspaceId" | "workspaceName" | "checkouts"> | null;
  updateBranchSyncDegradedForWorkspace: (workspaceId: string | null, value: boolean) => void;
};

export type UseWorkspaceBranchOperationsResult = {
  branches: GitBranch[];
  activeBranch: GitCurrentBranch | null;
  isLoadingBranches: boolean;
  isSwitchingBranch: boolean;
  refreshBranches: (force?: boolean) => Promise<void>;
  switchBranch: (branchName: string, onSwitched?: () => void) => Promise<void>;
  clearBranchData: (workspaceId?: string | null) => void;
};

export function useWorkspaceBranchOperations({
  activeWorkspace,
  updateBranchSyncDegradedForWorkspace,
}: UseWorkspaceBranchOperationsArgs): UseWorkspaceBranchOperationsResult {
  const queryClient = useQueryClient();
  const hostClient = useHostClient();
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;
  const activeCheckout = useWorkspaceCheckout(activeWorkspace);
  const activeCheckoutKey = activeCheckout && runnerWorkspaceKey(activeCheckout);
  // These observers never fetch; a workspace without a checkout reads no cached data.
  const branchesQuery = useQuery({
    ...repoBranchesQueryOptions(activeCheckout),
    enabled: false,
  });
  const currentBranchQuery = useQuery({
    ...currentBranchQueryOptions(activeCheckout),
    enabled: false,
  });
  const { begin, hasInFlight, isActive } = useAsyncActivityTracker();
  const branchRequestVersionRef = useRef(0);
  const currentWorkspaceIdRef = useRef(activeWorkspaceId);
  const currentCheckoutKeyRef = useRef(activeCheckoutKey);

  useLayoutEffect(() => {
    currentWorkspaceIdRef.current = activeWorkspaceId;
    currentCheckoutKeyRef.current = activeCheckoutKey;
  }, [activeWorkspaceId, activeCheckoutKey]);

  const clearBranchData = useCallback(
    (workspaceId = currentWorkspaceIdRef.current): void => {
      branchRequestVersionRef.current += 1;
      updateBranchSyncDegradedForWorkspace(workspaceId, false);
    },
    [updateBranchSyncDegradedForWorkspace],
  );

  const refreshBranchesForCheckout = useCallback(
    async (checkout: WorkspaceCheckoutRef, force = false): Promise<void> => {
      const requestVersion = ++branchRequestVersionRef.current;
      if (force) {
        await Promise.all([
          invalidateCurrentBranchQuery(queryClient, checkout),
          invalidateRepoBranchesQuery(queryClient, checkout),
        ]);
      }

      try {
        // A read from the last visit may still hold the old branch.
        await Promise.all(
          [gitQueryKeys.currentBranch(checkout), gitQueryKeys.branches(checkout)].map((queryKey) =>
            queryClient.cancelQueries({ queryKey, exact: true }),
          ),
        );
        await Promise.all([
          queryClient.fetchQuery({
            ...currentBranchQueryOptions(checkout),
            staleTime: 0,
          }),
          queryClient.fetchQuery({
            ...repoBranchesQueryOptions(checkout),
            staleTime: 0,
          }),
        ]);
      } catch (error) {
        if (error instanceof CancelledError) {
          return;
        }

        throw error;
      }

      if (
        branchRequestVersionRef.current === requestVersion &&
        currentCheckoutKeyRef.current === runnerWorkspaceKey(checkout)
      ) {
        updateBranchSyncDegradedForWorkspace(checkout.workspaceId, false);
      }
    },
    [queryClient, updateBranchSyncDegradedForWorkspace],
  );

  const refreshBranches = useCallback(
    async (force = true): Promise<void> => {
      if (activeWorkspace === null || (!force && !activeCheckout)) {
        clearBranchData();
        return;
      }

      try {
        if (!activeCheckout) throw new WorkspaceCheckoutMissingError(activeWorkspace.workspaceName);
        await refreshBranchesForCheckout(activeCheckout, force);
      } catch (error) {
        if (force) {
          toast.error("Branch data unavailable", {
            description: errorMessage(error),
          });
        }
        throw error;
      }
    },
    [activeWorkspace, activeCheckout, clearBranchData, refreshBranchesForCheckout],
  );

  const branches = branchesQuery.data ?? [];
  const activeBranch = currentBranchQuery.data ?? null;
  const hasBranchData = branchesQuery.data !== undefined && currentBranchQuery.data !== undefined;
  const isLoadingBranches =
    !hasBranchData && (branchesQuery.isFetching || currentBranchQuery.isFetching);
  const isSwitchingBranch = activeCheckoutKey !== null && isActive(activeCheckoutKey);

  const switchBranch = useCallback(
    async (branchName: string, onSwitched?: () => void): Promise<void> => {
      // A workspace without a checkout loads no branches, so the user cannot pick one.
      if (!activeCheckout || !branchName) {
        return;
      }

      const checkout = activeCheckout;
      const { workspaceId } = checkout;
      const target = runnerWorkspaceKey(checkout);
      if (hasInFlight(target)) {
        return;
      }

      const previousBranch =
        queryClient.getQueryData<GitCurrentBranch>(gitQueryKeys.currentBranch(checkout)) ??
        activeBranch;

      if (shouldSkipBranchSwitch(previousBranch, branchName)) {
        return;
      }

      branchRequestVersionRef.current += 1;
      const cancelBranchQueries = async (): Promise<void> => {
        await Promise.all([
          queryClient.cancelQueries(
            { queryKey: filesystemQueryKeys.treeRoot(checkout.runnerId, checkout.repoPath) },
            { silent: true },
          ),
          queryClient.cancelQueries(
            { queryKey: gitQueryKeys.currentBranch(checkout), exact: true },
            { silent: true },
          ),
          queryClient.cancelQueries(
            { queryKey: gitQueryKeys.branches(checkout), exact: true },
            { silent: true },
          ),
        ]);
      };
      const finishActivity = begin(target);
      try {
        await cancelBranchQueries();

        let current: GitCurrentBranch;

        try {
          current = await hostClient.gitSwitchBranch(checkout, branchName);
        } catch (error) {
          if (currentCheckoutKeyRef.current === target) {
            queryClient.setQueryData(gitQueryKeys.currentBranch(checkout), previousBranch);

            toast.error("Failed to switch branch", {
              description: errorMessage(error),
            });
          }
          return;
        }

        await cancelBranchQueries();

        // Old explorer observers still use the previous branch until React renders.
        queryClient.removeQueries({
          queryKey: filesystemQueryKeys.treeRoot(checkout.runnerId, checkout.repoPath),
        });
        queryClient.setQueryData(gitQueryKeys.currentBranch(checkout), current);
        if (currentCheckoutKeyRef.current === target) onSwitched?.();
        await Promise.all([
          invalidateGitWorkingDirectoryQueries(queryClient, checkout, checkout.repoPath),
          refreshWorkspaceFileQueries(queryClient, checkout.runnerId, checkout.repoPath, "full"),
        ]);
        if (currentCheckoutKeyRef.current === target) {
          updateBranchSyncDegradedForWorkspace(workspaceId, false);
        }

        try {
          await invalidateRepoBranchesQuery(queryClient, checkout);
          await loadRepoBranchesFromQuery(queryClient, checkout);
        } catch (error) {
          if (currentCheckoutKeyRef.current === target) {
            toast.error("Branch switched, but failed to refresh branch list", {
              description: errorMessage(error),
            });
          }
          throw error;
        }
      } finally {
        finishActivity();
      }
    },
    [
      activeBranch,
      activeCheckout,
      begin,
      hasInFlight,
      hostClient,
      queryClient,
      updateBranchSyncDegradedForWorkspace,
    ],
  );

  return {
    branches,
    activeBranch,
    isLoadingBranches,
    isSwitchingBranch,
    refreshBranches,
    switchBranch,
    clearBranchData,
  };
}
