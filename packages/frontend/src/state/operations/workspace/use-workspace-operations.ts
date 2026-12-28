import { useCallback, useState } from "react";
import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import type { ActiveWorkspace } from "@/types/state-slices";
import {
  type UseWorkspaceBranchOperationsResult,
  useWorkspaceBranchOperations,
} from "./use-workspace-branch-operations";
import { useWorkspaceBranchProbe } from "./use-workspace-branch-probe";
import {
  type UseWorkspaceSelectionOperationsResult,
  useWorkspaceSelectionOperations,
} from "./use-workspace-selection-operations";

type UseWorkspaceOperationsArgs = {
  activeWorkspace: ActiveWorkspace | null;
  setActiveWorkspace: (workspace: ActiveWorkspace | null) => void;
  clearTaskData: () => void;
};

type UseWorkspaceOperationsResult = UseWorkspaceSelectionOperationsResult &
  UseWorkspaceBranchOperationsResult & { branchSyncDegraded: boolean };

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

  const branchOperations = useWorkspaceBranchOperations({
    activeWorkspace,
    updateBranchSyncDegradedForWorkspace,
  });

  const selectionOperations = useWorkspaceSelectionOperations({
    activeWorkspace,
    setActiveWorkspace,
    clearTaskData,
    clearBranchData: branchOperations.clearBranchData,
  });

  const branchSyncDegraded =
    branchSyncDegradedState.workspaceId === activeWorkspaceId
      ? branchSyncDegradedState.value
      : false;

  useWorkspaceBranchProbe({
    activeCheckout,
    isSwitchingWorkspace: selectionOperations.isSwitchingWorkspace,
    isLoadingBranches: branchOperations.isLoadingBranches,
    isSwitchingBranch: branchOperations.isSwitchingBranch,
    setBranchSyncDegraded: updateBranchSyncDegradedForWorkspace,
  });

  return { ...selectionOperations, ...branchOperations, branchSyncDegraded };
}
