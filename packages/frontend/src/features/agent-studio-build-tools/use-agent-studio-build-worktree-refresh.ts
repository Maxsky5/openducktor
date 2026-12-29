import { useCallback } from "react";
import type { GitDiffRefresh } from "@openducktor/frontend-core/git/contracts";
import { isWorkflowAgentSession } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/workflow-session";
import type { AgentSessionState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { useToolCompletionRefresh } from "./use-tool-completion-refresh";

type BuildWorktreeRefreshSelectedView = {
  role: string | null;
  loadedSession: AgentSessionState | null;
};

type UseAgentStudioBuildWorktreeRefreshArgs = {
  selectedView: BuildWorktreeRefreshSelectedView;
  refreshWorktree: GitDiffRefresh;
};

export function useAgentStudioBuildWorktreeRefresh({
  selectedView: { role, loadedSession },
  refreshWorktree,
}: UseAgentStudioBuildWorktreeRefreshArgs): void {
  const showsSessionOfRole =
    role !== null &&
    loadedSession !== null &&
    isWorkflowAgentSession(loadedSession) &&
    loadedSession.sessionAssociation.role === role;
  const refresh = useCallback(() => {
    // Refresh errors remain in the affected Git and file views.
    void refreshWorktree("soft").catch(() => {});
  }, [refreshWorktree]);
  useToolCompletionRefresh(showsSessionOfRole ? loadedSession : null, refresh);
}
