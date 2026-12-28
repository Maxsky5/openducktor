import { REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY, type WorkspaceRef } from "@openducktor/contracts";
import type { AgentEnginePort } from "@openducktor/core";
import { useCallback, useMemo, useState } from "react";
import {
  type AgentMessageQueuesStore,
  createAgentMessageQueuesStore,
} from "../agent-message-queues-store";
import type { AgentSessionsStore } from "../agent-sessions-store";
import { loadAgentSessionContextFromQuery } from "../../queries/agent-session-context";
import {
  DEFAULT_HISTORY_PAGING,
  LOCAL_HISTORY_IN_PAGES,
  sessionHistoryPageQueryOptions,
  sessionHistoryQueryOptions,
} from "../../queries/agent-session-history";
import { getSessionHistoryFreshnessTracker } from "../../queries/agent-session-history-freshness-tracker";
import { updateSessionTodosQueryData } from "../../queries/agent-session-todos";
import { invalidateRepoTaskQueries } from "../../queries/tasks";
import { loadTaskWorkflowRole } from "../../queries/task-workflow-context";
import { loadSettingsSnapshotFromQuery } from "../../queries/workspace";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import type {
  ActiveWorkspace,
  AgentOperationsContextValue,
  AgentSessionHistoryLoadContextValue,
  AgentSessionReadModelStateContextValue,
} from "../../types/session-slices";
import type { EnsureSession, UpdateSession } from "./events/session-event-types";
import { createAgentSessionTranscriptEventConsumer } from "./events/session-transcript-events";
import { createOrchestratorPublicOperations } from "./handlers/public-operations";
import { createAgentSessionActions } from "./handlers/session-actions";
import {
  createLoadAgentSessionHistory,
  createLoadEarlierAgentSessionHistory,
  type SessionHistoryLoaderAdapter,
  type SessionHistoryPagingOptions,
} from "./history/session-history-loader";
import { createSessionHistoryReadGeneration } from "./history/session-history-read-generation";
import { createWorkflowSessionHistoryPromptPolicy } from "./history/workflow-session-history-policy";
import { useOrchestratorSessionState } from "./hooks/use-orchestrator-session-state";
import { useRepoSessionReadModel } from "./hooks/use-repo-session-read-model";
import { loadPromptSettings } from "../../queries/prompt-settings";
import {
  closeProjectedBackgroundQuestions,
  toContextUsage,
} from "./session-read-model/agent-session-live-projection";
import { useClientConnection } from "../../connection/client-connection-react";
import { createAgentOrchestratorDependencies } from "./support/orchestrator-dependencies";
import type { AgentOrchestratorDependencies } from "./support/orchestrator-ports";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";

type UseAgentOrchestratorOperationsArgs = {
  activeWorkspace: ActiveWorkspace | null;
  tasks: TaskCard[];
  isLoadingTasks: boolean;
  refreshTaskData: (scope: WorkspaceRef, taskIdOrIds?: string | string[]) => Promise<void>;
  agentEngine: AgentEnginePort;
  sessionStore?: AgentSessionsStore;
  messageQueues?: AgentMessageQueuesStore;
  /**
   * Keep this object stable. An inline object rebuilds session history callbacks on each render.
   */
  dependencies?: AgentOrchestratorDependencies;
  /** Page sizing of the chats that load their history in pages. */
  historyPaging?: SessionHistoryPagingOptions | undefined;
};

export type AgentOrchestratorState = {
  sessionStore: AgentSessionsStore;
  messageQueues: AgentMessageQueuesStore;
  operations: AgentOperationsContextValue;
  historyLoadActions: AgentSessionHistoryLoadContextValue;
  readModelState: AgentSessionReadModelStateContextValue;
};

export function useAgentOrchestratorOperations({
  activeWorkspace,
  tasks,
  isLoadingTasks,
  refreshTaskData,
  agentEngine,
  sessionStore: store,
  messageQueues: sharedQueues,
  dependencies,
  historyPaging,
}: UseAgentOrchestratorOperationsArgs): AgentOrchestratorState {
  const workspaceId = activeWorkspace?.workspaceId ?? null;
  const taskIds = useMemo(() => tasks.map((task) => task.id), [tasks]);
  const connection = useClientConnection();
  const resolvedDependencies = useMemo(
    () => dependencies ?? createAgentOrchestratorDependencies(connection),
    [connection, dependencies],
  );
  const { queryClient, hostPort, liveSessionHostPort } = resolvedDependencies;
  // The host owns every queue for the app lifetime. This store only mirrors them.
  const [messageQueues] = useState(() => sharedQueues ?? createAgentMessageQueuesStore());
  const { sessionStore, taskRef, currentWorkspaceIdRef, repoEpochRef, sessionTurnState } =
    useOrchestratorSessionState({
      workspaceId,
      tasks,
      historyFreshness: getSessionHistoryFreshnessTracker(queryClient),
      store,
    });
  const invalidateSessionStopQueries = useCallback(
    ({ workspaceId }: { workspaceId: string; taskId: string }) =>
      invalidateRepoTaskQueries(queryClient, { workspaceId }),
    [queryClient],
  );
  const updateSession = useCallback<UpdateSession>(
    (identity, updater) => sessionStore.updateSession(identity, updater),
    [sessionStore],
  );
  const closeBackgroundQuestions = useCallback(
    (
      identity: Parameters<typeof closeProjectedBackgroundQuestions>[1],
      requestIds: readonly string[],
    ) =>
      sessionStore.setSessionCollection((current) =>
        closeProjectedBackgroundQuestions(current, identity, requestIds),
      ),
    [sessionStore],
  );
  const ensureSession = useCallback<EnsureSession>(
    (identity, createSession) => {
      const current = sessionStore.getSessionSnapshot(identity);
      if (current) {
        return current;
      }

      const nextSession = createSession();
      sessionStore.replaceSession(nextSession);
      return nextSession;
    },
    [sessionStore],
  );
  const queryBackedPromptSettings = useCallback(
    (workspaceId: string) => loadPromptSettings(workspaceId, queryClient),
    [queryClient],
  );
  const transcriptEvents = useMemo(
    () =>
      createAgentSessionTranscriptEventConsumer({
        feedback: connection.feedback,
        readSession: sessionStore.getSessionSnapshot,
        ensureSession,
        updateSession,
        updateSessionTodos: (session, updater) =>
          updateSessionTodosQueryData(queryClient, session, updater),
        sessionTurnState,
      }),
    [
      connection.feedback,
      ensureSession,
      queryClient,
      sessionStore,
      sessionTurnState,
      updateSession,
    ],
  );
  const resolveHistoryPaging = useCallback(
    ({ runtimeKind }: AgentSessionIdentity): SessionHistoryPagingOptions | null => {
      // Only a remote host negotiates capabilities.
      const readsPages =
        connection.host.hasCapability?.(REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY) ??
        LOCAL_HISTORY_IN_PAGES[runtimeKind];
      return readsPages ? (historyPaging ?? DEFAULT_HISTORY_PAGING) : null;
    },
    [connection.host, historyPaging],
  );
  const historyReadGeneration = useMemo(() => createSessionHistoryReadGeneration(), []);
  const sessionHistoryLoaders = useMemo(() => {
    const adapter: SessionHistoryLoaderAdapter = {
      loadSessionHistory: (input) =>
        queryClient.fetchQuery(
          sessionHistoryQueryOptions(input, agentEngine.loadSessionHistory, queryClient),
        ),
      loadSessionHistoryPage: (input) =>
        queryClient.fetchQuery(
          sessionHistoryPageQueryOptions(input, agentEngine.loadSessionHistoryPage, queryClient),
        ),
    };
    const loaderArgs = {
      workspaceId,
      adapter,
      repoEpochRef,
      currentWorkspaceIdRef,
      readSessionSnapshot: sessionStore.getSessionSnapshot,
      updateSession,
      loadSystemPromptContext: createWorkflowSessionHistoryPromptPolicy({
        workspaceId,
        taskRef,
        loadPromptSettings: queryBackedPromptSettings,
      }),
      loadSettingsSnapshot: () => loadSettingsSnapshotFromQuery(queryClient),
      loadWorkflowRole: async (taskId: string, roleId: string) => {
        if (!workspaceId) throw new Error("Select a workspace before loading session policy.");
        return loadTaskWorkflowRole(queryClient, { workspaceId }, taskId, roleId);
      },
      historyReadGeneration,
      resolveHistoryPaging,
    };

    return {
      loadAgentSessionHistory: createLoadAgentSessionHistory(loaderArgs),
      loadEarlierAgentSessionHistory: createLoadEarlierAgentSessionHistory(loaderArgs),
    };
  }, [
    agentEngine,
    currentWorkspaceIdRef,
    historyReadGeneration,
    queryBackedPromptSettings,
    queryClient,
    repoEpochRef,
    resolveHistoryPaging,
    sessionStore,
    taskRef,
    updateSession,
    workspaceId,
  ]);
  const currentSessionReadModel = useRepoSessionReadModel({
    workspace: activeWorkspace,
    taskIds,
    isLoadingTasks,
    currentWorkspaceIdRef,
    repoEpochRef,
    commitSessionCollection: sessionStore.commitSessionCollection,
    applyLiveSessionEnvelope: sessionStore.applyLiveSessionEnvelope,
    recordHistoryEnvelope: sessionStore.recordHistoryEnvelope,
    messageQueues,
    liveSessionPort: liveSessionHostPort,
    transcriptEvents,
    queryClient,
    sessionReadPort: hostPort,
    feedback: connection.feedback,
  });
  const sessionActions = useMemo(
    () =>
      createAgentSessionActions({
        feedback: connection.feedback,
        workspaceId,
        adapter: agentEngine,
        messageQueues,
        readSessionSnapshot: sessionStore.getSessionSnapshot,
        taskRef,
        repoEpochRef,
        currentWorkspaceIdRef,
        sessionTurnState,
        updateSession,
        closeBackgroundQuestions,
        loadPromptSettings: queryBackedPromptSettings,
        liveSessionHost: liveSessionHostPort,
        refreshTaskData,
        invalidateSessionStopQueries,
      }),
    [
      agentEngine,
      connection.feedback,
      currentWorkspaceIdRef,
      closeBackgroundQuestions,
      messageQueues,
      invalidateSessionStopQueries,
      queryBackedPromptSettings,
      repoEpochRef,
      refreshTaskData,
      liveSessionHostPort,
      sessionStore,
      sessionTurnState,
      taskRef,
      updateSession,
      workspaceId,
    ],
  );
  const readModelState = useMemo<AgentSessionReadModelStateContextValue>(
    () => ({
      sessionReadModelLoadState: currentSessionReadModel.sessionReadModelLoadState,
      workspaceSessionRecordsError: currentSessionReadModel.workspaceSessionRecordsError,
      reloadSessionReadModel: currentSessionReadModel.reloadSessionReadModel,
      getSessionFault: currentSessionReadModel.getSessionFault,
    }),
    [currentSessionReadModel],
  );
  const operations = useMemo<AgentOperationsContextValue>(
    () =>
      createOrchestratorPublicOperations({
        agentEngine,
        sessionActions,
        feedback: connection.feedback,
        loadAgentSessionHistory: sessionHistoryLoaders.loadAgentSessionHistory,
        loadEarlierAgentSessionHistory: sessionHistoryLoaders.loadEarlierAgentSessionHistory,
        loadAgentSessionContext: async (session) => {
          if (!workspaceId) {
            throw new Error("Cannot load agent session context without an active workspace.");
          }
          const previousContextUsage = sessionStore.getSessionSnapshot(session)?.contextUsage;
          const contextUsage = await loadAgentSessionContextFromQuery(
            queryClient,
            {
              ...session,
              workspaceId,
            },
            liveSessionHostPort.agentSessionLiveLoadContext,
          );
          if (contextUsage) {
            sessionStore.updateSession(session, (current) => {
              if (current.contextUsage !== previousContextUsage) {
                return current;
              }
              return { ...current, contextUsage: toContextUsage(contextUsage) };
            });
          }
        },
      }),
    [
      agentEngine,
      connection.feedback,
      liveSessionHostPort,
      queryClient,
      sessionHistoryLoaders,
      sessionActions,
      sessionStore,
      workspaceId,
    ],
  );
  const historyLoadActions = useMemo<AgentSessionHistoryLoadContextValue>(
    () => ({
      loadAgentSessionHistory: sessionHistoryLoaders.loadAgentSessionHistory,
    }),
    [sessionHistoryLoaders],
  );

  return useMemo<AgentOrchestratorState>(
    () => ({
      sessionStore,
      messageQueues,
      operations,
      historyLoadActions,
      readModelState,
    }),
    [historyLoadActions, messageQueues, operations, readModelState, sessionStore],
  );
}
