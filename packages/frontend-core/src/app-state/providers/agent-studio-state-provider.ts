import type { AgentEnginePort } from "@openducktor/core";
import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  createElement,
  Fragment,
  memo,
  type PropsWithChildren,
  type ReactElement,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { errorMessage } from "../../lib/errors";
import type { ActiveWorkspace } from "../../types/session-slices";
import { hasNoProject, hasRepository } from "../../workspaces/workspace-functions";
import {
  failedAgentSessionReadModelLoadState,
  loadingAgentSessionReadModelLoadState,
  readyAgentSessionReadModelLoadState,
  sessionReadModelLoadStates,
  unresolvedLiveStreamFailure,
} from "../../types/agent-session-read-model";
import {
  createAgentMessageQueuesStore,
  type AgentMessageQueuesStore,
} from "../../sessions/agent-message-queues-store";
import { createAgentSessionsStore } from "../../sessions/agent-sessions-store";
import {
  useRequiredContext,
  useTaskControlContext,
  WorkspaceScopeContext,
} from "../app-state-contexts";
import {
  AgentMessageQueuesContext,
  AgentOperationsContext,
  AgentSessionHistoryLoadContext,
  AgentSessionHistoryPagingContext,
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
} from "../../sessions/session-contexts";
import {
  type AgentOrchestratorState,
  useAgentOrchestratorOperations,
} from "../../sessions/agent-orchestrator/use-agent-orchestrator-operations";
import type { SessionHistoryPagingOptions } from "../../sessions/agent-orchestrator/history/session-history-loader";
import { createAgentOrchestratorDependencies } from "../../sessions/agent-orchestrator/support/orchestrator-dependencies";
import { useClientConnection } from "../../connection/client-connection-react";
import type { AgentOrchestratorDependencies } from "../../sessions/agent-orchestrator/support/orchestrator-ports";
import { repoTaskDataQueryOptions } from "../../queries/tasks";
import { getSessionHistoryFreshnessTracker } from "../../queries/agent-session-history-freshness-tracker";
import {
  createWorkspaceAgentSessions,
  type WorkspaceAgentSessions,
} from "../../sessions/workspace-agent-sessions";
import { WorkspaceSessionLiveSourceContext } from "../../workspace-activity/workspace-session-live-source";
import { useActiveSessionHistoryKeeper } from "../../sessions/agent-orchestrator/history/active-session-history-keeper";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";

const EMPTY_TASKS: TaskCard[] = [];

type AgentStudioRegistryContextValue = {
  registry: WorkspaceAgentSessions;
  unselected: AgentOrchestratorState;
};

const AgentStudioRegistryContext = createContext<AgentStudioRegistryContextValue | null>(null);

function AgentStudioWorkspaceProviders({
  workspaceId,
  registry,
  unselected,
  children,
}: PropsWithChildren<{
  workspaceId: string | null;
  registry: WorkspaceAgentSessions;
  unselected: AgentOrchestratorState;
}>): ReactElement {
  const selected = useSyncExternalStore(
    registry.subscribe,
    () => registry.getController(workspaceId),
    () => registry.getController(workspaceId),
  );
  const sessionStore = useMemo(() => registry.createView(workspaceId), [registry, workspaceId]);
  const state = selected ?? unselected;
  const { workspaces } = useRequiredContext(WorkspaceScopeContext, "AgentStudioWorkspaceProviders");
  // No project before its first use has no session to load. Its controller starts with the workspace.
  const isUnused =
    workspaceId !== null && !hasRepository({ workspaceId }) && !hasNoProject(workspaces);
  const readModelState = useMemo(() => {
    if (selected || !workspaceId) return state.readModelState;
    return {
      ...state.readModelState,
      sessionReadModelLoadState: isUnused
        ? readyAgentSessionReadModelLoadState(workspaceId)
        : loadingAgentSessionReadModelLoadState(workspaceId),
    };
  }, [isUnused, selected, workspaceId, state.readModelState]);
  return createElement(
    AgentOperationsContext.Provider,
    { value: state.operations },
    createElement(
      AgentSessionHistoryLoadContext.Provider,
      { value: state.historyLoadActions },
      createElement(
        AgentSessionReadModelStateContext.Provider,
        { value: readModelState },
        createElement(AgentSessionsContext.Provider, { value: sessionStore }, children),
      ),
    ),
  );
}

/**
 * Binds session store, read model, history loading, and agent operations directly to one open
 * workspace from the multi-workspace registry without waiting for the global active workspace
 * transition to commit.
 */
export function AgentStudioWorkspaceScope({
  workspaceId,
  children,
}: PropsWithChildren<{ workspaceId: string }>): ReactElement {
  const context = useRequiredContext(AgentStudioRegistryContext, "AgentStudioWorkspaceScope");
  return createElement(
    AgentStudioWorkspaceProviders,
    {
      workspaceId,
      registry: context.registry,
      unselected: context.unselected,
    },
    children,
  );
}

export function AgentStudioStateProvider({
  agentEngine,
  keepActiveTranscriptsCurrent = false,
  historyPaging,
  children,
}: PropsWithChildren<{
  agentEngine: AgentEnginePort;
  /**
   * Reads the history of active and recent sessions in each workspace before they open, as a
   * client does that loses its live stream while it sleeps (see `useActiveSessionHistoryKeeper`).
   */
  keepActiveTranscriptsCurrent?: boolean;
  /** Optional page sizing for remote hosts that advertise `history.compact_pages.v1`. */
  historyPaging?: SessionHistoryPagingOptions | undefined;
}>): ReactElement {
  const { activeWorkspace, workspaces } = useRequiredContext(
    WorkspaceScopeContext,
    "AgentStudioStateProvider",
  );
  const { refreshTaskData } = useTaskControlContext();
  const liveSource = useRequiredContext(
    WorkspaceSessionLiveSourceContext,
    "AgentStudioStateProvider",
  );
  const connection = useClientConnection();
  const [registry] = useState(createWorkspaceAgentSessions);
  const [messageQueues] = useState(createAgentMessageQueuesStore);
  const dependencies = useMemo(() => {
    const defaults = createAgentOrchestratorDependencies(connection);
    return {
      ...defaults,
      liveSessionHostPort: {
        ...defaults.liveSessionHostPort,
        observeAgentSessionLive: liveSource.observeAgentSessionLive,
      },
    };
  }, [connection, liveSource]);
  const unselected = useAgentOrchestratorOperations({
    activeWorkspace: null,
    tasks: EMPTY_TASKS,
    isLoadingTasks: false,
    refreshTaskData,
    agentEngine,
    dependencies,
    messageQueues,
    historyPaging,
  });
  const workspaceId = activeWorkspace?.workspaceId ?? null;
  const registryContextValue = useMemo(() => ({ registry, unselected }), [registry, unselected]);

  // The controller list stays one child, so a workspace change never remounts the providers.
  return createElement(
    Fragment,
    null,
    workspaces.map((workspace) =>
      createElement(WorkspaceSessionController, {
        key: workspace.workspaceId,
        workspace,
        agentEngine,
        registry,
        messageQueues,
        dependencies,
        historyPaging,
      }),
    ),
    keepActiveTranscriptsCurrent
      ? workspaces.map((workspace) =>
          createElement(WorkspaceHistoryKeeper, {
            key: workspace.workspaceId,
            workspaceId: workspace.workspaceId,
            registry,
          }),
        )
      : null,
    createElement(
      AgentStudioRegistryContext.Provider,
      { value: registryContextValue },
      createElement(
        AgentSessionHistoryPagingContext.Provider,
        { value: historyPaging ?? null },
        createElement(
          AgentMessageQueuesContext.Provider,
          { value: messageQueues },
          createElement(
            AgentStudioWorkspaceProviders,
            { workspaceId, registry, unselected },
            children,
          ),
        ),
      ),
    ),
  );
}

type WorkspaceControllerProps = {
  workspace: ActiveWorkspace;
  agentEngine: AgentEnginePort;
  registry: WorkspaceAgentSessions;
  messageQueues: AgentMessageQueuesStore;
  dependencies: AgentOrchestratorDependencies;
  historyPaging?: SessionHistoryPagingOptions | undefined;
};

const WorkspaceSessionController = memo(function WorkspaceSessionController({
  workspace,
  agentEngine,
  registry,
  messageQueues,
  dependencies,
  historyPaging,
}: WorkspaceControllerProps): null {
  const { refreshTaskData } = useTaskControlContext();
  const taskQuery = useQuery(repoTaskDataQueryOptions(workspace), dependencies.queryClient);
  const [sessionStore] = useState(() =>
    createAgentSessionsStore(
      workspace.workspaceId,
      getSessionHistoryFreshnessTracker(dependencies.queryClient),
    ),
  );
  const state = useAgentOrchestratorOperations({
    activeWorkspace: workspace,
    tasks: taskQuery.data?.tasks ?? EMPTY_TASKS,
    isLoadingTasks: taskQuery.isPending || taskQuery.isError,
    refreshTaskData,
    agentEngine,
    sessionStore,
    messageQueues,
    dependencies,
    historyPaging,
  });
  const { refetch } = taskQuery;
  const controller = useMemo(() => {
    if (!taskQuery.isError) return state;
    const { sessionReadModelLoadState, runnerLoadStates, reloadSessionReadModel } =
      state.readModelState;
    const readModelNeedsReload =
      sessionReadModelLoadState.kind === "failed" ||
      Array.from(runnerLoadStates?.values() ?? []).some(
        (stream) => unresolvedLiveStreamFailure(stream) !== null,
      );
    const taskFailure = failedAgentSessionReadModelLoadState(
      workspace.workspaceId,
      `Failed to load workspace tasks: ${errorMessage(taskQuery.error)}`,
      "task-records",
    );
    return {
      ...state,
      readModelState: {
        ...state.readModelState,
        ...sessionReadModelLoadStates(taskFailure, runnerLoadStates ?? new Map()),
        reloadSessionReadModel: (runnerId?: string) => {
          void refetch();
          if (readModelNeedsReload) reloadSessionReadModel(runnerId);
        },
      },
    };
  }, [state, taskQuery.error, taskQuery.isError, refetch, workspace.workspaceId]);
  useLayoutEffect(() => {
    registry.publish(workspace.workspaceId, controller);
  }, [controller, registry, workspace.workspaceId]);
  useLayoutEffect(
    () => () => {
      registry.release(workspace.workspaceId);
      messageQueues.clearWorkspace(workspace.workspaceId);
    },
    [registry, messageQueues, workspace.workspaceId],
  );
  return null;
});

/** Keeps the active transcripts of one workspace current once its controller is ready. */
const WorkspaceHistoryKeeper = memo(function WorkspaceHistoryKeeper({
  workspaceId,
  registry,
}: {
  workspaceId: string;
  registry: WorkspaceAgentSessions;
}): null {
  const controller = useSyncExternalStore(
    registry.subscribe,
    () => registry.getController(workspaceId),
    () => registry.getController(workspaceId),
  );
  useActiveSessionHistoryKeeper({
    sessionStore: controller?.sessionStore ?? null,
    loadHistory: controller?.historyLoadActions.loadAgentSessionHistory ?? null,
    readModel: controller?.readModelState ?? null,
  });
  return null;
});
