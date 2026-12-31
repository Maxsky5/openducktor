import { useQueryClient } from "@tanstack/react-query";
import { memo, type ReactElement, useCallback, useEffect, useMemo } from "react";
import { useTaskExecutionToolTabs } from "@/components/features/agents/use-task-execution-tool-tabs";
import { RepositoryBranchSwitcher } from "@/components/features/repository/repository-branch-switcher";
import { useAgentStudioBuildWorktreeRefresh } from "@/features/agent-studio-build-tools/use-agent-studio-build-worktree-refresh";
import { useAgentSession } from "@openducktor/frontend-core/sessions/session-store-hooks";
import type { GitDiffRefresh } from "@openducktor/frontend-core/git/contracts";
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

/** The branch control of the Git tab. A constant keeps the tab view from rendering again. */
const REPOSITORY_BRANCH_CONTROL = <RepositoryBranchSwitcher layout="inline" />;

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
        repositoryBranchControl: REPOSITORY_BRANCH_CONTROL,
      },
    }),
    [baseToolsModel],
  );
  const toolTabs = useTaskExecutionToolTabs(toolsModel);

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
  const loadedSession = useAgentSession(selectedView.sessionIdentity);

  useAgentStudioBuildWorktreeRefresh({
    selectedView: {
      role: isPanelOpen ? selectedView.role : null,
      loadedSession,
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
  const loadedSession = useAgentSession(selectedView.sessionIdentity);
  const refreshSelectedFile = useCallback<GitDiffRefresh>(async () => {
    await Promise.all(
      rootPaths.map((rootPath) => refreshWorkspaceFileQueries(queryClient, runnerId, rootPath)),
    );
  }, [queryClient, rootPaths, runnerId]);

  useAgentStudioBuildWorktreeRefresh({
    selectedView: { role: selectedView.role, loadedSession },
    refreshWorktree: refreshSelectedFile,
  });

  return null;
}
