import type { RepoConfig, WorkspaceAgentStudioState } from "@openducktor/contracts";
import type { AgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import type { AgentSessionReadModelLoadState } from "@openducktor/frontend-core/types/agent-session-read-model";
import { buildAgentStudioReadState } from "./agent-studio-workspace-state";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";

export type AgentStudioWorkspaceStateLoadModel = {
  loadedAgentStudioState: WorkspaceAgentStudioState | null;
  agentStudioState: WorkspaceAgentStudioState | null;
  isLoading: boolean;
  error: Error | null;
  canSave: boolean;
};

export const buildAgentStudioStateLoad = ({
  activeWorkspaceId,
  repoConfig,
  error,
  isQueryPending,
  tasks,
  isLoadingTasks,
  tasksAreCurrent,
  sessions,
  sessionReadModelLoadState,
}: {
  activeWorkspaceId: string | null;
  repoConfig: RepoConfig | undefined;
  error: Error | null;
  isQueryPending: boolean;
  tasks: readonly TaskCard[];
  isLoadingTasks: boolean;
  tasksAreCurrent: boolean;
  sessions: readonly AgentSessionSummary[];
  sessionReadModelLoadState: AgentSessionReadModelLoadState;
}): AgentStudioWorkspaceStateLoadModel => {
  const loadedAgentStudioState =
    activeWorkspaceId && !error ? (repoConfig?.agentStudioState ?? null) : null;
  let agentStudioState: WorkspaceAgentStudioState | null = null;
  if (loadedAgentStudioState && !isLoadingTasks) {
    agentStudioState = tasksAreCurrent
      ? buildAgentStudioReadState({
          state: loadedAgentStudioState,
          tasks,
          sessions,
          sessionsReady: sessionReadModelLoadState.kind === "ready",
        })
      : loadedAgentStudioState;
  }
  const isLoading = isQueryPending || isLoadingTasks;
  const canSave =
    agentStudioState !== null && tasksAreCurrent && sessionReadModelLoadState.kind === "ready";

  return {
    loadedAgentStudioState,
    agentStudioState,
    isLoading,
    error,
    canSave,
  };
};
