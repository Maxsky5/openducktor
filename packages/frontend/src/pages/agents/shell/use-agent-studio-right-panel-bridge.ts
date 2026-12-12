import type { RunnerId } from "@openducktor/contracts";
import { useMemo } from "react";
import type { AgentStudioOrchestrationSelectionContext } from "../use-agent-studio-orchestration-controller";
import type { UseAgentsPageRightPanelModelArgs } from "../right-panel/use-agents-page-right-panel-model";

type AgentStudioRightPanelBridgeSelection = Pick<AgentStudioOrchestrationSelectionContext, "view">;

type UseAgentStudioRightPanelBridgeArgs = {
  activeWorkspace: UseAgentsPageRightPanelModelArgs["activeWorkspace"];
  buildTools: UseAgentsPageRightPanelModelArgs["buildTools"];
  selection: AgentStudioRightPanelBridgeSelection;
  panel: UseAgentsPageRightPanelModelArgs["panel"];
  pullRequestReviewUnavailableReason: string | null;
  documentsModel: UseAgentsPageRightPanelModelArgs["documentsModel"];
  fileContext: UseAgentsPageRightPanelModelArgs["fileContext"];
  files: UseAgentsPageRightPanelModelArgs["files"];
  setTaskTargetBranch: NonNullable<UseAgentsPageRightPanelModelArgs["setTaskTargetBranch"]>;
  detectingPullRequestTaskIds: UseAgentsPageRightPanelModelArgs["detectingPullRequestTaskIds"];
  onDetectPullRequest: UseAgentsPageRightPanelModelArgs["onDetectPullRequest"];
  gitProviderContext?: UseAgentsPageRightPanelModelArgs["gitProviderContext"];
  gitProviderReadError?: UseAgentsPageRightPanelModelArgs["gitProviderReadError"];
};

type AgentStudioRightPanelRuntimeModel = {
  activeWorkspace: UseAgentsPageRightPanelModelArgs["activeWorkspace"];
  buildTools: UseAgentsPageRightPanelModelArgs["buildTools"];
  selectedView: UseAgentsPageRightPanelModelArgs["selectedView"];
  panel: UseAgentsPageRightPanelModelArgs["panel"];
  pullRequestReviewUnavailableReason: UseAgentsPageRightPanelModelArgs["pullRequestReviewUnavailableReason"];
  documentsModel: UseAgentsPageRightPanelModelArgs["documentsModel"];
  fileContext: UseAgentsPageRightPanelModelArgs["fileContext"];
  files: UseAgentsPageRightPanelModelArgs["files"];
  setTaskTargetBranch: NonNullable<UseAgentsPageRightPanelModelArgs["setTaskTargetBranch"]>;
  detectingPullRequestTaskIds: UseAgentsPageRightPanelModelArgs["detectingPullRequestTaskIds"];
  onDetectPullRequest: UseAgentsPageRightPanelModelArgs["onDetectPullRequest"];
  gitProviderContext?: UseAgentsPageRightPanelModelArgs["gitProviderContext"];
  gitProviderReadError: string | null;
};

export type AgentStudioBuildWorktreeRefreshModel = {
  isPanelOpen: boolean;
  selectedView: {
    role: AgentStudioOrchestrationSelectionContext["view"]["role"];
    loadedSession: AgentStudioOrchestrationSelectionContext["view"]["selectedSession"]["loadedSession"];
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
  rightPanel: AgentStudioRightPanelRuntimeModel;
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

  const rightPanelBridge = useMemo<AgentStudioRightPanelBridgeModel | null>(() => {
    if (!hasTask) {
      return null;
    }

    return {
      buildWorktreeRefresh: {
        isPanelOpen,
        selectedView: {
          role: selection.view.role,
          loadedSession: selection.view.selectedSession.loadedSession,
        },
      },
      rightPanel: {
        activeWorkspace,
        buildTools,
        selectedView: selection.view,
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
    selection.view,
    setTaskTargetBranch,
  ]);

  const rootPaths = files.openRootPaths;
  const runnerId = activeWorkspace?.checkout?.runnerId ?? null;
  const selectedFileRefresh = useMemo<AgentStudioSelectedFileRefreshModel | null>(() => {
    if (isPanelOpen || rootPaths.length === 0 || runnerId === null) {
      return null;
    }

    return {
      runnerId,
      rootPaths,
      selectedView: {
        role: selection.view.role,
        loadedSession: selection.view.selectedSession.loadedSession,
      },
    };
  }, [isPanelOpen, rootPaths, runnerId, selection.view]);

  return {
    rightPanelBridge,
    selectedFileRefresh,
  };
}
