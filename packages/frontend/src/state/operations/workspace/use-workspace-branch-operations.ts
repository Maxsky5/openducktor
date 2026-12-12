import type { GitBranch, GitCurrentBranch } from "@openducktor/contracts";
import { CancelledError, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  filesystemQueryKeys,
  invalidateWorkspaceFileQueries,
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
  requireWorkspaceCheckoutRef,
  type WorkspaceCheckoutRef,
} from "@openducktor/frontend-core/workspaces/workspace-runner";
import type { ActiveWorkspace } from "@/types/state-slices";
import { shouldSkipBranchSwitch } from "./workspace-operations-model";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";

type UseWorkspaceBranchOperationsArgs = {
  activeWorkspace: Pick<ActiveWorkspace, "workspaceId" | "workspaceName" | "checkout"> | null;
  updateBranchSyncDegradedForWorkspace: (workspaceId: string | null, value: boolean) => void;
};

type UseWorkspaceBranchOperationsResult = {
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
  // These observers never fetch; a workspace without a checkout reads no cached data.
  const branchesQuery = useQuery({
    ...repoBranchesQueryOptions(activeCheckout),
    enabled: false,
  });
  const currentBranchQuery = useQuery({
    ...currentBranchQueryOptions(activeCheckout),
    enabled: false,
  });
  const [switchingBranchWorkspaceIds, setSwitchingBranchWorkspaceIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const branchRequestVersionRef = useRef(0);
  const latestSwitchRequestVersionByWorkspaceRef = useRef(new Map<string, number>());
  const currentWorkspaceIdRef = useRef(activeWorkspaceId);

  useLayoutEffect(() => {
    currentWorkspaceIdRef.current = activeWorkspaceId;
  }, [activeWorkspaceId]);

  const isCurrentBranchRequest = useCallback(
    (workspaceId: string, requestVersion: number): boolean =>
      branchRequestVersionRef.current === requestVersion &&
      currentWorkspaceIdRef.current === workspaceId,
    [],
  );

  const isLatestSwitchRequest = useCallback(
    (workspaceId: string, requestVersion: number): boolean =>
      latestSwitchRequestVersionByWorkspaceRef.current.get(workspaceId) === requestVersion,
    [],
  );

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

      if (isCurrentBranchRequest(checkout.workspaceId, requestVersion)) {
        updateBranchSyncDegradedForWorkspace(checkout.workspaceId, false);
      }
    },
    [isCurrentBranchRequest, queryClient, updateBranchSyncDegradedForWorkspace],
  );

  const refreshBranches = useCallback(
    async (force = true): Promise<void> => {
      if (activeWorkspace === null) {
        clearBranchData();
        return;
      }

      try {
        // A workspace without a checkout reports that it needs its repository folder again.
        await refreshBranchesForCheckout(requireWorkspaceCheckoutRef(activeWorkspace), force);
      } catch (error) {
        if (force) {
          toast.error("Branch data unavailable", {
            description: errorMessage(error),
          });
        }
        throw error;
      }
    },
    [activeWorkspace, clearBranchData, refreshBranchesForCheckout],
  );

  const branches = branchesQuery.data ?? [];
  const activeBranch = currentBranchQuery.data ?? null;
  const hasBranchData = branchesQuery.data !== undefined && currentBranchQuery.data !== undefined;
  const isLoadingBranches =
    !hasBranchData && (branchesQuery.isFetching || currentBranchQuery.isFetching);
  const isSwitchingBranch = activeWorkspaceId
    ? switchingBranchWorkspaceIds.has(activeWorkspaceId)
    : false;

  const switchBranch = useCallback(
    async (branchName: string, onSwitched?: () => void): Promise<void> => {
      // A workspace without a checkout loads no branches, so the user cannot pick one.
      if (!activeCheckout || !branchName) {
        return;
      }

      const checkout = activeCheckout;
      const { workspaceId } = checkout;
      if (latestSwitchRequestVersionByWorkspaceRef.current.has(workspaceId)) {
        return;
      }

      const cachedActiveBranch =
        queryClient.getQueryData<GitCurrentBranch>(gitQueryKeys.currentBranch(checkout)) ??
        activeBranch;

      if (shouldSkipBranchSwitch(cachedActiveBranch, branchName)) {
        return;
      }

      const previousBranch = cachedActiveBranch;
      const requestVersion = ++branchRequestVersionRef.current;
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
      latestSwitchRequestVersionByWorkspaceRef.current.set(workspaceId, requestVersion);
      setSwitchingBranchWorkspaceIds((currentWorkspaceIds) => {
        const nextWorkspaceIds = new Set(currentWorkspaceIds);
        nextWorkspaceIds.add(workspaceId);
        return nextWorkspaceIds;
      });

      try {
        await cancelBranchQueries();

        let current: GitCurrentBranch;

        try {
          current = await hostClient.gitSwitchBranch(checkout, branchName);
        } catch (error) {
          if (
            isLatestSwitchRequest(workspaceId, requestVersion) &&
            currentWorkspaceIdRef.current === workspaceId
          ) {
            queryClient.setQueryData(gitQueryKeys.currentBranch(checkout), previousBranch);

            toast.error("Failed to switch branch", {
              description: errorMessage(error),
            });
          }
          return;
        }

        if (!isLatestSwitchRequest(workspaceId, requestVersion)) {
          return;
        }

        await cancelBranchQueries();

        if (!isLatestSwitchRequest(workspaceId, requestVersion)) {
          return;
        }

        // Old explorer observers still use the previous branch until React renders.
        queryClient.removeQueries({
          queryKey: filesystemQueryKeys.treeRoot(checkout.runnerId, checkout.repoPath),
        });
        queryClient.setQueryData(gitQueryKeys.currentBranch(checkout), current);
        onSwitched?.();
        await Promise.all([
          invalidateGitWorkingDirectoryQueries(queryClient, checkout, checkout.repoPath),
          invalidateWorkspaceFileQueries(queryClient, checkout.runnerId, checkout.repoPath),
        ]);
        if (currentWorkspaceIdRef.current === workspaceId) {
          updateBranchSyncDegradedForWorkspace(workspaceId, false);
        }

        try {
          await invalidateRepoBranchesQuery(queryClient, checkout);
          await loadRepoBranchesFromQuery(queryClient, checkout);
        } catch (error) {
          if (isLatestSwitchRequest(workspaceId, requestVersion)) {
            if (currentWorkspaceIdRef.current === workspaceId) {
              toast.error("Branch switched, but failed to refresh branch list", {
                description: errorMessage(error),
              });
            }

            throw error;
          }
        }
      } finally {
        if (isLatestSwitchRequest(workspaceId, requestVersion)) {
          latestSwitchRequestVersionByWorkspaceRef.current.delete(workspaceId);
          setSwitchingBranchWorkspaceIds((currentWorkspaceIds) => {
            const nextWorkspaceIds = new Set(currentWorkspaceIds);
            nextWorkspaceIds.delete(workspaceId);
            return nextWorkspaceIds;
          });
        }
      }
    },
    [
      activeBranch,
      activeCheckout,
      hostClient,
      isLatestSwitchRequest,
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
