import { useQueryClient } from "@tanstack/react-query";
import { memo, type ReactElement, useCallback, useEffect, useLayoutEffect, useMemo } from "react";
import { useOptionalAgentSessionTranscriptDialog } from "@/components/features/agents/agent-chat/agent-session-transcript-dialog-context";
import { useTaskExecutionToolTabs } from "@/components/features/agents/use-task-execution-tool-tabs";
import { RepositoryBranchSwitcher } from "@/components/features/repository/repository-branch-switcher";
import { useAgentStudioBuildWorktreeRefresh } from "@/features/agent-studio-build-tools/use-agent-studio-build-worktree-refresh";
import type { GitDiffRefresh } from "@openducktor/frontend-core/git/contracts";
import { useSessionViewActive } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { SessionPanel } from "@/features/session-panels";
import { refreshWorkspaceFileQueries } from "@openducktor/frontend-core/queries/filesystem";
import {
  type UseAgentsPageRightPanelModelArgs,
  useAgentsPageRightPanelModel,
} from "../right-panel/use-agents-page-right-panel-model";
import type {
  AgentStudioBuildWorktreeRefreshModel,
  AgentStudioSelectedFileRefreshModel,
} from "./use-agent-studio-right-panel-bridge";
import {
  useForwardedWorktreeRefresh,
  type WorktreeRefreshRef,
} from "./use-forwarded-worktree-refresh";

export const AgentsPageRightPanelRuntime = memo(function AgentsPageRightPanelRuntime({
  refreshWorktreeRef,
  renderPanel = true,
  ...args
}: UseAgentsPageRightPanelModelArgs & {
  refreshWorktreeRef: WorktreeRefreshRef;
  renderPanel?: boolean;
}): ReactElement | null {
  const { toolsModel: baseToolsModel, refreshWorktree } = useAgentsPageRightPanelModel(args);
  // The Git panel shows the branch switcher only for the repository root.
  const toolsModel = useMemo(
    () => ({
      ...baseToolsModel,
      gitModel: {
        ...baseToolsModel.gitModel,
        repositoryBranchControl: <RepositoryBranchSwitcher layout="inline" />,
      },
    }),
    [baseToolsModel],
  );
  const toolTabs = useTaskExecutionToolTabs(toolsModel);

  const registerFileSaveHandler =
    useOptionalAgentSessionTranscriptDialog()?.registerFileSaveHandler;
  // The transcript dialog has one save handler, so only the shown view registers.
  const isActive = useSessionViewActive();
  const workspaceId = args.activeWorkspace?.workspaceId ?? null;
  const taskId = args.selectedView.taskId;
  const contextMode = toolsModel.gitModel.contextMode;
  useLayoutEffect(() => {
    if (!isActive) return;
    return registerFileSaveHandler?.((savedWorkspaceId, savedTaskId) => {
      if (savedWorkspaceId === workspaceId && savedTaskId === taskId && contextMode === "worktree")
        // File queries render refresh failures independently from the completed save.
        void refreshWorktree("soft").catch(() => {});
    });
  }, [isActive, registerFileSaveHandler, workspaceId, taskId, contextMode, refreshWorktree]);

  useEffect(() => {
    refreshWorktreeRef.current = refreshWorktree;
    return () => {
      if (refreshWorktreeRef.current === refreshWorktree) {
        refreshWorktreeRef.current = null;
      }
    };
  }, [refreshWorktree, refreshWorktreeRef]);

  return renderPanel ? <SessionPanel model={args.panel} toolTabs={toolTabs} /> : null;
});

export function AgentsPageBuildWorktreeRefreshRuntime({
  isPanelOpen,
  selectedView,
  refreshWorktreeRef,
}: {
  isPanelOpen: boolean;
  selectedView: AgentStudioBuildWorktreeRefreshModel["selectedView"];
  refreshWorktreeRef: WorktreeRefreshRef;
}): null {
  const refreshWorktree = useForwardedWorktreeRefresh(refreshWorktreeRef);

  useAgentStudioBuildWorktreeRefresh({
    selectedView: {
      role: isPanelOpen ? selectedView.role : null,
      loadedSession: selectedView.loadedSession,
    },
    refreshWorktree,
  });

  return null;
}

/** Refreshes the open file tabs after a build session changes files while the Diffs tab is hidden. */
export function AgentsPageSelectedFileRefreshRuntime({
  runnerId,
  rootPaths,
  selectedView,
}: AgentStudioSelectedFileRefreshModel): null {
  const queryClient = useQueryClient();
  const refreshSelectedFile = useCallback<GitDiffRefresh>(async () => {
    await Promise.all(
      rootPaths.map((rootPath) => refreshWorkspaceFileQueries(queryClient, runnerId, rootPath)),
    );
  }, [queryClient, rootPaths, runnerId]);

  useAgentStudioBuildWorktreeRefresh({
    selectedView,
    refreshWorktree: refreshSelectedFile,
  });

  return null;
}
