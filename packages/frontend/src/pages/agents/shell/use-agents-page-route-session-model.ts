import {
  notificationRouteSessionIdentity,
  notificationRouteStateSchema,
} from "@openducktor/frontend-core/notifications/notification-route-state";
import {
  type SessionNavigationRecovery,
  useSessionNavigationRecovery,
} from "@openducktor/frontend-core/sessions/navigation/use-session-navigation-recovery";
import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useLocation, useNavigationType, useSearchParams } from "react-router";
import type { AgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { useAgentSessionReadModelState } from "@/state/app-state-provider";
import { useWorkspaceRepositorySettings } from "@/state/queries/use-workspace-repository-settings";
import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import type { ActiveWorkspace } from "@/types/state-slices";
import type { AgentStudioQueryUpdate } from "../query-sync/agent-studio-navigation";
import { createAgentStudioStateSnapshot } from "../agent-studio-workspace-state";
import { useAgentStudioQuerySync } from "../query-sync/use-agent-studio-query-sync";
import { useAgentStudioSelectionController } from "../use-agent-studio-selection-controller";
import { useAgentStudioWorkspaceStateSave } from "../use-agent-studio-workspace-state-save";
import { useAgentStudioWorkspaceStateLoad } from "../use-agent-studio-workspace-state-load";
import {
  type FileTabsLeaveController,
  type LeaveApply,
  type LeaveOptions,
  useFileTabsLeaveController,
  useFileTabsLeaveGuard,
} from "@/features/file-tabs/use-file-tabs-leave-controller";
import { sessionPanelOwnerKey } from "@/features/session-panels";
import type { SessionNavigationTarget } from "@openducktor/frontend-core/sessions/navigation/session-navigation-target";
import { usePublishVisibleSessionTarget } from "@openducktor/frontend-core/sessions/navigation/visible-session-target";
import { useStableAgentSessionIdentity } from "@openducktor/frontend-core/lib/use-stable-agent-session-identity";
import type { SelectAgentStudioSelection } from "./agent-studio-selection-state";
import { useAgentStudioSelectionState } from "./use-agent-studio-selection-state";
import { useSessionViewActive } from "@openducktor/frontend-core/sessions/navigation/session-view-context";

type UseAgentsPageRouteSessionModelArgs = {
  activeWorkspaceId: string | null;
  workspace: ActiveWorkspace | null;
  tasks: Parameters<typeof useAgentStudioSelectionController>[0]["tasks"];
  tasksAreCurrent: boolean;
  isForegroundLoadingTasks: boolean;
  sessions: AgentSessionSummary[];
};

export type AgentsPageRouteSessionModel = SessionNavigationRecovery & {
  repository: ReturnType<typeof useWorkspaceRepositorySettings>;
  workspaceCheckout: ReturnType<typeof useWorkspaceCheckout>;
  scheduleQueryUpdate: (updates: AgentStudioQueryUpdate) => void;
  selection: ReturnType<typeof useAgentStudioSelectionController>;
  selectAgentStudioSelection: SelectAgentStudioSelection;
  /** Asks before a change leaves unsaved edits of the file tabs of the task. */
  fileTabsLeave: FileTabsLeaveController;
};

export function useAgentsPageRouteSessionModel({
  activeWorkspaceId,
  workspace,
  tasks,
  tasksAreCurrent,
  isForegroundLoadingTasks,
  sessions,
}: UseAgentsPageRouteSessionModelArgs): AgentsPageRouteSessionModel {
  const isActive = useSessionViewActive();
  const { key: locationKey, state: locationState } = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigationType = useNavigationType();
  const { sessionReadModelLoadState } = useAgentSessionReadModelState();
  const {
    loadedAgentStudioState,
    agentStudioState,
    isLoading: isLoadingAgentStudioState,
    error: agentStudioStateLoadError,
    retry: retryAgentStudioStateLoad,
    canSave: canSaveAgentStudioState,
  } = useAgentStudioWorkspaceStateLoad({
    activeWorkspaceId,
    tasks,
    isLoadingTasks: isForegroundLoadingTasks,
    tasksAreCurrent,
    sessions,
    sessionReadModelLoadState,
  });

  const {
    taskIdParam,
    sessionExternalIdParam,
    hasExplicitRoleParam,
    keepSessionlessParam,
    roleFromQuery,
    isWorkspaceRestorePending,
    isNavigationPending,
    isWorkspaceStateLoaded,
    navigationPersistenceError,
    updateQuery,
    writeQueryNow,
  } = useAgentStudioQuerySync({
    activeWorkspaceId,
    agentStudioState,
    isLoadingAgentStudioState,
    agentStudioStateError: agentStudioStateLoadError,
    retryAgentStudioStateLoad,
    locationKey,
    locationState,
    navigationType,
    searchParams,
    setSearchParams,
    enabled: isActive,
  });

  const scheduleQueryUpdate = useCallback(
    (updates: AgentStudioQueryUpdate): void => {
      // Keep the URL write out of the click's main render.
      startTransition(() => {
        updateQuery(updates);
      });
    },
    [updateQuery],
  );

  const routeSessionIdentity = useMemo(() => {
    const state = notificationRouteStateSchema.safeParse(locationState);
    return notificationRouteSessionIdentity(
      state.success ? state.data.notificationTarget : null,
      activeWorkspaceId,
      taskIdParam,
      sessionExternalIdParam,
    );
  }, [locationState, taskIdParam, sessionExternalIdParam, activeWorkspaceId]);

  // The selection asks the file tabs of the task that it shows, which the selection gives below.
  const leaveTransition = useRef<FileTabsLeaveController["requestContextTransition"] | null>(null);
  const requestContextTransition = useCallback(
    (apply: LeaveApply, cancel?: () => void, options?: LeaveOptions) => {
      const request = leaveTransition.current;
      if (!request) throw new Error("The file tabs are not ready. Try again.");
      request(apply, cancel, options);
    },
    [],
  );
  const {
    selection: selectionState,
    isRoutePending,
    selectAgentStudioSelection: applyAgentStudioSelection,
  } = useAgentStudioSelectionState({
    activeWorkspaceId,
    routeSessionIdentity,
    keepSessionlessParam,
    isNavigationPending,
    isWorkspaceRestorePending,
    taskIdParam,
    sessionExternalIdParam,
    hasExplicitRoleParam,
    roleFromQuery,
    // Write user-initiated role/session selections directly to the router URL so SessionViews
    // switches immediately without first re-rendering the departing AgentsPage in a transition.
    scheduleQueryUpdate: writeQueryNow,
    requestContextTransition,
  });
  const selectAgentStudioSelection: SelectAgentStudioSelection = applyAgentStudioSelection;
  const task = tasks.find((item) => item.id === selectionState.taskId);
  const target = useWorkspaceCheckout(workspace, task?.runnerId ?? task?.pendingRunnerId);
  const repository = useWorkspaceRepositorySettings({
    activeWorkspaceId,
    runnerId: target?.runnerId,
  });
  const { repoSettings, isLoadingRepoSettings } = repository;
  const selection = useAgentStudioSelectionController({
    activeWorkspaceId,
    isWorkspaceRestorePending,
    tasks,
    isLoadingTasks: isForegroundLoadingTasks,
    sessions,
    taskIdParam,
    sessionExternalIdParam,
    hasExplicitRoleParam,
    roleFromQuery,
    selectionState,
    repoSettings,
    isLoadingRepoSettings,
  });

  const stateSnapshot = useMemo(
    () =>
      createAgentStudioStateSnapshot({
        openTaskIds: loadedAgentStudioState?.openTaskIds ?? [],
        taskId: selection.view.taskId,
        role: selection.view.role,
        externalSessionId: selection.view.selectedSession.identity?.externalSessionId ?? null,
      }),
    [
      loadedAgentStudioState?.openTaskIds,
      selection.view.role,
      selection.view.selectedSession.identity?.externalSessionId,
      selection.view.taskId,
    ],
  );
  const { saveError: stateSaveError, retrySave: retryAgentStudioStateSave } =
    useAgentStudioWorkspaceStateSave({
      workspaceId: activeWorkspaceId,
      loadedState: loadedAgentStudioState,
      state: stateSnapshot,
      enabled:
        isActive &&
        canSaveAgentStudioState &&
        isWorkspaceStateLoaded &&
        !isWorkspaceRestorePending &&
        !isRoutePending &&
        selection.view.selectedTask !== null,
    });
  const navigationRecovery = useSessionNavigationRecovery({
    scopeKey: `${activeWorkspaceId}:${selection.view.taskId}`,
    readError: navigationPersistenceError,
    writeError: stateSaveError,
    retryRead: retryAgentStudioStateLoad,
    retryWrite: retryAgentStudioStateSave,
  });

  useEffect(() => {
    if (!isActive || isRoutePending || !selection.queryUpdate) {
      return;
    }

    scheduleQueryUpdate(selection.queryUpdate);
  }, [isActive, isRoutePending, scheduleQueryUpdate, selection.queryUpdate]);

  const workspaceCheckout = useWorkspaceCheckout(
    workspace,
    selection.view.selectedTask?.runnerId ?? selection.view.selectedTask?.pendingRunnerId,
  );
  const fileTabsOwnerKey =
    activeWorkspaceId && selection.view.taskId
      ? sessionPanelOwnerKey({
          kind: "task",
          workspaceId: activeWorkspaceId,
          taskId: selection.view.taskId,
        })
      : null;
  const fileTabsLeave = useFileTabsLeaveController({
    ownerKey: fileTabsOwnerKey,
    repoPath: workspaceCheckout?.repoPath ?? null,
  });
  useLayoutEffect(() => {
    leaveTransition.current = fileTabsLeave.requestContextTransition;
  }, [fileTabsLeave.requestContextTransition]);
  useFileTabsLeaveGuard(fileTabsLeave);

  const visibleIdentity = useStableAgentSessionIdentity(selection.view.selectedSession.identity);
  const visibleTaskId = selection.view.taskId;
  const visibleRole = selection.view.role;
  const visibleTarget = useMemo<SessionNavigationTarget | null>(() => {
    if (!activeWorkspaceId || !visibleTaskId) return null;
    return visibleIdentity && visibleRole
      ? {
          kind: "task_session",
          workspaceId: activeWorkspaceId,
          taskId: visibleTaskId,
          role: visibleRole,
          identity: visibleIdentity,
        }
      : { kind: "task", workspaceId: activeWorkspaceId, taskId: visibleTaskId, role: visibleRole };
  }, [activeWorkspaceId, visibleIdentity, visibleRole, visibleTaskId]);
  usePublishVisibleSessionTarget(
    !isActive || navigationRecovery.navigationPersistenceError ? null : visibleTarget,
  );

  return {
    ...navigationRecovery,
    repository,
    workspaceCheckout,
    scheduleQueryUpdate,
    selection,
    selectAgentStudioSelection,
    fileTabsLeave,
  };
}
