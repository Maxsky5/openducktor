import type { WorkspaceRecord } from "@openducktor/contracts";
import { type PropsWithChildren, type ReactElement, useEffect, useMemo, useRef } from "react";
import {
  useActiveWorkspaceContext,
  useTaskControlContext,
  WorkspaceScopeContext,
  type WorkspaceScopeContextValue,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  WorkspaceBranchStateContext,
  WorkspaceOperationsContext,
  type WorkspaceOperationsContextValue,
  WorkspacePresenceContext,
  WorkspaceStateContext,
} from "../app-state-contexts";
import { findSessionWorkspace } from "@openducktor/frontend-core/workspaces/workspace-functions";
import type { WorkspaceStateContextValue } from "@/types/state-slices";
import { useRepoSettingsOperations } from "../operations/workspace/use-repo-settings-operations";
import { useWorkspaceOperations } from "../operations/workspace/use-workspace-operations";

export function WorkspaceStateProvider({ children }: PropsWithChildren): ReactElement {
  const { activeWorkspace, setActiveWorkspace } = useActiveWorkspaceContext();
  const { clearTaskData } = useTaskControlContext();

  const {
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
  } = useWorkspaceOperations({
    activeWorkspace,
    setActiveWorkspace,
    clearTaskData,
  });

  const lastResolvedActiveWorkspaceRef = useRef<WorkspaceRecord | null>(null);

  const matchedActiveWorkspace = useMemo(
    () =>
      activeWorkspace
        ? (findSessionWorkspace(workspaces, activeWorkspace.workspaceId) ?? null)
        : null,
    [activeWorkspace, workspaces],
  );

  const resolvedActiveWorkspace = useMemo(() => {
    if (matchedActiveWorkspace) {
      return matchedActiveWorkspace;
    }

    if (!activeWorkspace) {
      return null;
    }

    const previous = lastResolvedActiveWorkspaceRef.current;
    if (previous && previous.workspaceId === activeWorkspace.workspaceId) {
      return previous;
    }

    return null;
  }, [activeWorkspace, matchedActiveWorkspace]);

  useEffect(() => {
    if (matchedActiveWorkspace) {
      lastResolvedActiveWorkspaceRef.current = matchedActiveWorkspace;
      return;
    }

    if (!activeWorkspace) {
      lastResolvedActiveWorkspaceRef.current = null;
    }
  }, [activeWorkspace, matchedActiveWorkspace]);

  const {
    saveSettingsSnapshot,
    saveAgentModelFavorites,
    detectGithubRepository,
    previewSettingsSnapshotRuntime,
  } = useRepoSettingsOperations({ applyWorkspaceRecords });

  const workspaceStateValue = useMemo<WorkspaceStateContextValue>(
    () => ({
      isSwitchingWorkspace,
      isLoadingBranches,
      isSwitchingBranch,
      branchSyncDegraded,
      workspaces,
      closedWorkspaces,
      incompleteRemovals,
      activeWorkspace: resolvedActiveWorkspace,
      branches,
      activeBranch,
      commitWorkspaceProviderSetup,
      selectWorkspace,
      closeWorkspace,
      removeWorkspace,
      reopenWorkspace,
      resolveWorkspacePath,
      reorderWorkspaces,
      switchBranch,
      saveSettingsSnapshot,
      saveAgentModelFavorites,
      detectGithubRepository,
      previewSettingsSnapshotRuntime,
    }),
    [
      activeBranch,
      resolvedActiveWorkspace,
      commitWorkspaceProviderSetup,
      branches,
      closedWorkspaces,
      incompleteRemovals,
      closeWorkspace,
      isLoadingBranches,
      isSwitchingBranch,
      isSwitchingWorkspace,
      branchSyncDegraded,
      removeWorkspace,
      reopenWorkspace,
      resolveWorkspacePath,
      reorderWorkspaces,
      saveSettingsSnapshot,
      saveAgentModelFavorites,
      detectGithubRepository,
      previewSettingsSnapshotRuntime,
      selectWorkspace,
      switchBranch,
      workspaces,
    ],
  );

  const workspaceBranchStateValue = useMemo(
    () => ({
      activeWorkspace: resolvedActiveWorkspace,
      branches,
      activeBranch,
      isLoadingBranches,
      isSwitchingBranch,
      branchSyncDegraded,
      switchBranch,
    }),
    [
      activeBranch,
      resolvedActiveWorkspace,
      branches,
      isLoadingBranches,
      isSwitchingBranch,
      branchSyncDegraded,
      switchBranch,
    ],
  );

  const workspacePresenceValue = useMemo(
    () => ({
      hasWorkspaces: workspaces.length + closedWorkspaces.length + incompleteRemovals.length > 0,
      hasLoadedWorkspaceList,
      workspaceRecordsAreCurrent,
      isLoadingWorkspaces,
      workspaceLoadError,
      retryWorkspaces: refreshWorkspaces,
    }),
    [
      hasLoadedWorkspaceList,
      workspaceRecordsAreCurrent,
      isLoadingWorkspaces,
      closedWorkspaces.length,
      incompleteRemovals.length,
      refreshWorkspaces,
      workspaceLoadError,
      workspaces.length,
    ],
  );

  const workspaceScopeValue = useMemo<WorkspaceScopeContextValue>(
    () => ({ workspaces, activeWorkspace: resolvedActiveWorkspace }),
    [resolvedActiveWorkspace, workspaces],
  );

  const workspaceOperationsValue = useMemo<WorkspaceOperationsContextValue>(
    () => ({ refreshBranches, clearBranchData }),
    [clearBranchData, refreshBranches],
  );

  return (
    <WorkspaceOperationsContext.Provider value={workspaceOperationsValue}>
      <WorkspacePresenceContext.Provider value={workspacePresenceValue}>
        <WorkspaceBranchStateContext.Provider value={workspaceBranchStateValue}>
          <WorkspaceStateContext.Provider value={workspaceStateValue}>
            <WorkspaceScopeContext.Provider value={workspaceScopeValue}>
              {children}
            </WorkspaceScopeContext.Provider>
          </WorkspaceStateContext.Provider>
        </WorkspaceBranchStateContext.Provider>
      </WorkspacePresenceContext.Provider>
    </WorkspaceOperationsContext.Provider>
  );
}
