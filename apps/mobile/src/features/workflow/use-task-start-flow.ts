import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import { useTaskActionTasks } from "@openducktor/frontend-core/queries/use-task-action-tasks";
import type { WorkspaceRecord } from "@openducktor/contracts";
import {
  TasksStateContext,
  useRequiredContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { useAgentSessionSummaries } from "@openducktor/frontend-core/sessions/session-store-hooks";
import { useSessionStartWorkflowRunner } from "@openducktor/frontend-core/sessions/start/use-session-start-workflow-runner";
import {
  type OpenTaskView,
  useTaskSessionStartFlow,
} from "@openducktor/frontend-core/tasks/workflow/use-task-session-start-flow";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigation } from "expo-router";
import { showNoSession } from "./task-action-routing";
import { useModelFavorites } from "@/features/model-picker/use-model-favorites";
import { useSheetNavigation } from "./use-sheet-navigation";
import { useWorkspaceRepoSettings } from "./use-workspace-repo-settings";
import { useVisibleHandoff } from "@/features/session-startup/use-visible-handoff";
import { useStartupAttempt } from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import { useStartupSheetClose } from "@/features/session-startup/startup-presentation-context";
import { useRepairedStartupHandoff } from "@/features/session-startup/use-repaired-startup-handoff";

export function useTaskStartFlow(workspace: WorkspaceRecord) {
  const connection = useClientConnection();
  const [backgroundAttemptId, setBackgroundAttemptId] = useState<string | null>(null);
  const { tasks: boardTasks } = useRequiredContext(TasksStateContext, "useTaskStartFlow");
  const tasks = useTaskActionTasks(workspace, boardTasks);
  const sessions = useAgentSessionSummaries();
  const {
    repoSettings,
    repoSettingsReady,
    repoSettingsError,
    repoSettingsRefreshError,
    retryRepoSettings,
    branches,
    branchesFailure,
    gitProvider,
  } = useWorkspaceRepoSettings(workspace);
  const favoriteState = useModelFavorites();
  const navigation = useSheetNavigation(workspace.workspaceId);
  const routeNavigation = useNavigation();
  const visibleHandoff = useVisibleHandoff();
  const { workspaceId } = workspace;
  const checkout = useWorkspaceCheckout(workspace);
  const runSessionStartWorkflow = useSessionStartWorkflowRunner({ workspace });
  const openTaskView = useCallback<OpenTaskView>(
    (target) => {
      if (target.kind === "task_session") {
        const startup = connection.startupAttempts.getSnapshot().find((attempt) => {
          const destination = attempt.navigationTarget;
          return (
            attempt.presentation === "dialog" &&
            destination?.kind === "task_session" &&
            destination.workspaceId === target.workspaceId &&
            agentSessionIdentityKey(destination.identity) ===
              agentSessionIdentityKey(target.identity)
          );
        });
        return visibleHandoff(() => {
          if (
            !routeNavigation.isFocused() ||
            (startup &&
              (!connection.startupAttempts.isReadyForHandoff(startup.id) ||
                connection.startupAttempts.getAttempt(startup.id)?.presentation !== "dialog"))
          )
            return;
          navigation.openSession(target.identity);
        });
      }
      // The flow opens the task when the role has no session to continue.
      const task = tasks.find(({ id }) => id === target.taskId);
      if (target.role && task) showNoSession(connection.feedback, task, target.role);
      navigation.openTask(target.taskId);
    },
    [connection, navigation, routeNavigation, visibleHandoff, tasks],
  );
  const flow = useTaskSessionStartFlow({
    activeWorkspaceId: workspaceId,
    branches,
    favoriteState,
    repoSettings,
    tasks,
    sessions,
    openTaskView,
    workspaceCheckout: checkout,
    runSessionStartWorkflow,
    onBackgroundTransfer: setBackgroundAttemptId,
  });
  const start = flow.sessionStartModal;
  const attemptId = start?.phase.kind === "progress" ? start.phase.startupAttemptId : null;
  const attempt = useStartupAttempt(attemptId);
  useStartupSheetClose(attemptId, navigation.close);
  useRepairedStartupHandoff(attempt);
  useEffect(() => {
    if (attemptId && !attempt) navigation.close();
  }, [attempt, attemptId, navigation]);
  // Let the sheet's removal guard update before closing it.
  useEffect(() => {
    if (backgroundAttemptId) navigation.close();
  }, [backgroundAttemptId, navigation]);
  const settings = useMemo(() => {
    const error = repoSettingsError ? errorMessage(repoSettingsError) : null;
    let blockedReason: string | null = null;
    if (error) blockedReason = "Repository settings did not load.";
    else if (!repoSettingsReady) blockedReason = "Loading repository settings…";
    return {
      blockedReason,
      error,
      refreshError: repoSettingsRefreshError ? errorMessage(repoSettingsRefreshError) : null,
      retry: retryRepoSettings,
    };
  }, [repoSettingsError, repoSettingsRefreshError, repoSettingsReady, retryRepoSettings]);
  return {
    flow,
    navigation,
    tasks,
    sessions,
    settings,
    branchesFailure,
    gitProvider,
    backgroundAttemptId,
  };
}
