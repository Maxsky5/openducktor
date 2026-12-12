import { useCallback, useState } from "react";
import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import type { ActiveWorkspace } from "@/types/state-slices";
import { useWorkspaceBranchOperations } from "./use-workspace-branch-operations";
import { useWorkspaceBranchProbe } from "./use-workspace-branch-probe";
import { useWorkspaceSelectionOperations } from "./use-workspace-selection-operations";
import type { UseWorkspaceOperationsResult } from "./workspace-operations-types";

type UseWorkspaceOperationsArgs = {
  activeWorkspace: ActiveWorkspace | null;
  setActiveWorkspace: (workspace: ActiveWorkspace | null) => void;
  clearTaskData: () => void;
};

export function useWorkspaceOperations({
  activeWorkspace,
  setActiveWorkspace,
  clearTaskData,
}: UseWorkspaceOperationsArgs): UseWorkspaceOperationsResult {
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;
  // One object for each checkout, so the branch hooks can compare it by reference.
  const activeCheckout = useWorkspaceCheckout(activeWorkspace);
  const [branchSyncDegradedState, setBranchSyncDegradedState] = useState<{
    workspaceId: string | null;
    value: boolean;
  }>({
    workspaceId: activeWorkspaceId,
    value: false,
  });
  const updateBranchSyncDegradedForWorkspace = useCallback(
    (workspaceId: string | null, value: boolean): void => {
      setBranchSyncDegradedState((current) =>
        current.workspaceId === workspaceId && current.value === value
          ? current
          : { workspaceId, value },
      );
    },
    [],
  );

  const {
    branches,
    activeBranch,
    isLoadingBranches,
    isSwitchingBranch,
    refreshBranches,
    switchBranch,
    clearBranchData,
  } = useWorkspaceBranchOperations({
    activeWorkspace,
    updateBranchSyncDegradedForWorkspace,
  });

  const {
    workspaces,
    closedWorkspaces,
    incompleteRemovals,
    hasLoadedWorkspaceList,
    workspaceRecordsAreCurrent,
    isLoadingWorkspaces,
    workspaceLoadError,
    isSwitchingWorkspace,
    refreshWorkspaces,
    commitWorkspaceProviderSetup,
    selectWorkspace,
    closeWorkspace,
    removeWorkspace,
    reopenWorkspace,
    resolveWorkspacePath,
    reorderWorkspaces,
    applyWorkspaceRecords,
  } = useWorkspaceSelectionOperations({
    activeWorkspace,
    setActiveWorkspace,
    clearTaskData,
    clearBranchData,
  });

  const branchSyncDegraded =
    branchSyncDegradedState.workspaceId === activeWorkspaceId
      ? branchSyncDegradedState.value
      : false;

  useWorkspaceBranchProbe({
    activeCheckout,
    isSwitchingWorkspace,
    isLoadingBranches,
    isSwitchingBranch,
    setBranchSyncDegraded: updateBranchSyncDegradedForWorkspace,
  });

  return {
    workspaces,
    closedWorkspaces,
    incompleteRemovals,
    hasLoadedWorkspaceList,
    workspaceRecordsAreCurrent,
    isLoadingWorkspaces,
    workspaceLoadError,
    branches,
    activeBranch,
    isSwitchingWorkspace,
    isLoadingBranches,
    isSwitchingBranch,
    branchSyncDegraded,
    refreshWorkspaces,
    commitWorkspaceProviderSetup,
    selectWorkspace,
    closeWorkspace,
    removeWorkspace,
    reopenWorkspace,
    resolveWorkspacePath,
    reorderWorkspaces,
    refreshBranches,
    switchBranch,
    clearBranchData,
    applyWorkspaceRecords,
  };
}
