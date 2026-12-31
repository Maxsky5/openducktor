import type { RunnerId } from "@openducktor/contracts";
import { useMemo } from "react";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentStudioOrchestrationSelectionContext } from "../use-agent-studio-orchestration-controller";
import type { UseAgentsPageRightPanelModelArgs } from "../right-panel/use-agents-page-right-panel-model";

type UseAgentStudioRightPanelBridgeArgs = Omit<UseAgentsPageRightPanelModelArgs, "selectedView"> &
  Required<Pick<UseAgentsPageRightPanelModelArgs, "setTaskTargetBranch">> & {
    selection: Pick<AgentStudioOrchestrationSelectionContext, "view">;
  };

export type AgentStudioBuildWorktreeRefreshModel = {
  isPanelOpen: boolean;
  selectedView: {
    role: AgentStudioOrchestrationSelectionContext["view"]["role"];
    /** The panel runtime reads the session, so a new message does not change this model. */
    sessionIdentity: AgentSessionIdentity | null;
  };
};

export type AgentStudioSelectedFileRefreshModel = {
  /** The runner of the open file tabs: the runner of the workspace checkout. */
  runnerId: RunnerId;
  /** The folders of the open file tabs. */
  rootPaths: readonly string[];
  selectedView: AgentStudioBuildWorktreeRefreshModel["selectedView"];
};

export type AgentStudioRightPanelBridgeModel = {
  buildWorktreeRefresh: AgentStudioBuildWorktreeRefreshModel;
  rightPanel: UseAgentsPageRightPanelModelArgs;
};

export type AgentStudioRightPanelShellModel = {
  rightPanelBridge: AgentStudioRightPanelBridgeModel | null;
  selectedFileRefresh: AgentStudioSelectedFileRefreshModel | null;
};

export function useAgentStudioRightPanelBridge({
  activeWorkspace,
  buildTools,
  selection,
  panel,
  pullRequestReviewUnavailableReason,
  documentsModel,
  fileContext,
  files,
  setTaskTargetBranch,
  detectingPullRequestTaskIds,
  onDetectPullRequest,
  gitProviderContext,
  gitProviderReadError = null,
}: UseAgentStudioRightPanelBridgeArgs): AgentStudioRightPanelShellModel {
  const hasTask = Boolean(selection.view.taskId);
  const isPanelOpen = panel.isVisible;

  const { role, taskId, selectedTask } = selection.view;
  const { identity: sessionIdentity } = selection.view.selectedSession;

  const rightPanelBridge = useMemo<AgentStudioRightPanelBridgeModel | null>(() => {
    if (!hasTask) {
      return null;
    }

    return {
      buildWorktreeRefresh: {
        isPanelOpen,
        selectedView: { role, sessionIdentity },
      },
      rightPanel: {
        activeWorkspace,
        buildTools,
        selectedView: { taskId, selectedTask, sessionIdentity },
        panel,
        pullRequestReviewUnavailableReason,
        documentsModel,
        fileContext,
        files,
        setTaskTargetBranch,
        detectingPullRequestTaskIds,
        onDetectPullRequest,
        gitProviderContext,
        gitProviderReadError,
      },
    };
  }, [
    activeWorkspace,
    buildTools,
    detectingPullRequestTaskIds,
    documentsModel,
    gitProviderContext,
    gitProviderReadError,
    hasTask,
    isPanelOpen,
    onDetectPullRequest,
    fileContext,
    files,
    panel,
    pullRequestReviewUnavailableReason,
    role,
    selectedTask,
    sessionIdentity,
    setTaskTargetBranch,
    taskId,
  ]);

  const rootPaths = files.openRootPaths;
  const { runnerId } = fileContext;
  const selectedFileRefresh = useMemo<AgentStudioSelectedFileRefreshModel | null>(() => {
    if (isPanelOpen || rootPaths.length === 0 || runnerId === null) {
      return null;
    }

    return {
      runnerId,
      rootPaths,
      selectedView: { role, sessionIdentity },
    };
  }, [isPanelOpen, role, rootPaths, runnerId, sessionIdentity]);

  return {
    rightPanelBridge,
    selectedFileRefresh,
  };
}
