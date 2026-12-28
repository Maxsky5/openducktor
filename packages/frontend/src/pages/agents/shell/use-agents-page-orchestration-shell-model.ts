import { createElement, type ReactElement } from "react";
import { TaskSideChat } from "./task-side-chat";
import type { TaskSideChatController } from "./task-side-chat-controller-context";
import type { SideChatRow } from "@openducktor/frontend-core/sessions/side-chats";
import type { ChatFileLinkOwner } from "@/components/features/agents/agent-chat/agent-chat-file-link-context";
import { useAgentMessageSendPolicy } from "@openducktor/frontend-core/sessions/send/use-agent-message-send-policy";
import { useCallback, useMemo } from "react";
import type { AgentStudioTaskQuickAction } from "@/components/features/agents/agent-studio-header.types";
import type { RepositoryGitProviderContext } from "@openducktor/contracts";
import type { RunSessionStartWorkflow } from "@openducktor/frontend-core/sessions/start/session-start-orchestration";
import type { useAgentOperations } from "@/state/app-state-provider";
import type { RepoSettingsInput } from "@/types/state-slices";
import type { AgentStudioChatDraftScope } from "@openducktor/frontend-core/sessions/composer/agent-studio-chat-draft";
import { useAgentStudioOrchestrationController } from "../use-agent-studio-orchestration-controller";
import { useAgentStudioRebaseConflictResolution } from "../use-agent-studio-rebase-conflict-resolution";
import type { AgentsPageRouteSessionModel } from "./use-agents-page-route-session-model";
import { useAgentSessionsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";

type UseAgentsPageOrchestrationShellModelArgs = {
  sideChats: import("@openducktor/frontend-core/sessions/side-chats").SideChatScope;
  activeWorkspaceId: string | null;
  branches: Parameters<typeof useAgentStudioOrchestrationController>[0]["branches"];
  runtimeDefinitions: Parameters<
    typeof useAgentStudioOrchestrationController
  >[0]["runtimeDefinitions"];
  repoSettings: RepoSettingsInput | null;
  gitProviderContext: RepositoryGitProviderContext | undefined;
  gitProviderReadError: string | null;
  workspaceName: string | null;
  workspaceCheckout: WorkspaceCheckoutRef | null;
  isForegroundLoadingTasks: boolean;
  routeSession: AgentsPageRouteSessionModel;
  openTaskDetails: () => void;
  runTaskQuickAction: (action: AgentStudioTaskQuickAction) => void;
  runSessionStartWorkflow: RunSessionStartWorkflow;
  agentOperations: Pick<
    ReturnType<typeof useAgentOperations>,
    | "sendAgentMessage"
    | "continueInterruptedTurn"
    | "cancelUsageLimitAutoResume"
    | "stopAgentSession"
    | "loadAgentSessionHistory"
    | "updateAgentSessionModel"
    | "replyAgentApproval"
    | "answerAgentQuestion"
  >;
};

export type AgentsPageOrchestrationShellModel = {
  renderSideChat: (row: SideChatRow, fileOwner: ChatFileLinkOwner) => ReactElement | null;
  sideChatController: TaskSideChatController;
  orchestration: ReturnType<typeof useAgentStudioOrchestrationController>;
  orchestrationSelection: Parameters<typeof useAgentStudioOrchestrationController>[0]["selection"];
  handleResolveRebaseConflict: ReturnType<
    typeof useAgentStudioRebaseConflictResolution
  >["handleResolveRebaseConflict"];
};

export function useAgentsPageOrchestrationShellModel({
  sideChats,
  activeWorkspaceId,
  branches,
  runtimeDefinitions,
  repoSettings,
  gitProviderContext,
  gitProviderReadError,
  workspaceName,
  workspaceCheckout,
  isForegroundLoadingTasks,
  routeSession,
  openTaskDetails,
  runTaskQuickAction,
  runSessionStartWorkflow,
  agentOperations,
}: UseAgentsPageOrchestrationShellModelArgs): AgentsPageOrchestrationShellModel {
  const { selection, scheduleQueryUpdate, selectAgentStudioSelection } = routeSession;
  const sessions = useAgentSessionsContext();
  const assertSessionCanSend = useAgentMessageSendPolicy();
  const assertCanPrepareSession = useCallback(
    (identity: AgentSessionIdentity) => {
      const session = sessions.getSessionSnapshot(identity);
      if (!session)
        throw new Error("The session is still loading. Wait for it to load, then send your draft.");
      assertSessionCanSend(session);
    },
    [sessions, assertSessionCanSend],
  );

  const composer = useMemo(
    () =>
      ({
        workspaceId: activeWorkspaceId,
        draftScope: {
          taskId: selection.view.taskId,
          role: selection.view.role,
          session: selection.view.selectedSession.identity,
        },
      }) satisfies { draftScope: AgentStudioChatDraftScope; workspaceId: string | null },
    [
      activeWorkspaceId,
      selection.view.role,
      selection.view.selectedSession.identity,
      selection.view.taskId,
    ],
  );

  const orchestrationSelection = useMemo<
    AgentsPageOrchestrationShellModel["orchestrationSelection"]
  >(
    () => ({
      ...selection,
      isLoadingTasks: isForegroundLoadingTasks,
    }),
    [isForegroundLoadingTasks, selection],
  );
  const actions = useMemo<TaskSideChatController["actions"]>(
    () => ({
      scheduleQueryUpdate,
      openTaskDetails,
      runTaskQuickAction,
      runSessionStartWorkflow,
      sendAgentMessage: agentOperations.sendAgentMessage,
      assertCanPrepareSession,
      continueInterruptedTurn: agentOperations.continueInterruptedTurn,
      cancelUsageLimitAutoResume: agentOperations.cancelUsageLimitAutoResume,
      stopAgentSession: agentOperations.stopAgentSession,
      loadAgentSessionHistory: agentOperations.loadAgentSessionHistory,
      updateAgentSessionModel: agentOperations.updateAgentSessionModel,
      replyAgentApproval: agentOperations.replyAgentApproval,
      answerAgentQuestion: agentOperations.answerAgentQuestion,
      selectAgentStudioSelection,
    }),
    [
      agentOperations,
      assertCanPrepareSession,
      openTaskDetails,
      runSessionStartWorkflow,
      runTaskQuickAction,
      scheduleQueryUpdate,
      selectAgentStudioSelection,
    ],
  );
  const controllerInput = useMemo<TaskSideChatController>(
    () => ({
      sideChats,
      activeWorkspaceId,
      branches,
      runtimeDefinitions,
      repoSettings,
      gitProviderContext,
      gitProviderReadError,
      workspaceName,
      workspaceCheckout,
      selection: orchestrationSelection,
      composer,
      actions,
    }),
    [
      actions,
      activeWorkspaceId,
      branches,
      composer,
      gitProviderContext,
      gitProviderReadError,
      orchestrationSelection,
      repoSettings,
      runtimeDefinitions,
      sideChats,
      workspaceCheckout,
      workspaceName,
    ],
  );
  const orchestration = useAgentStudioOrchestrationController(controllerInput);
  const renderSideChat = useCallback(
    (row: SideChatRow, fileOwner: ChatFileLinkOwner) =>
      createElement(TaskSideChat, { row, fileOwner }),
    [],
  );

  const { handleResolveRebaseConflict } = useAgentStudioRebaseConflictResolution({
    workspaceId: activeWorkspaceId,
    assertSessionCanSend,
    selection,
    scheduleQueryUpdate,
    startSessionRequest: orchestration.startSessionRequest,
  });

  return {
    renderSideChat,
    sideChatController: controllerInput,
    orchestration,
    orchestrationSelection,
    handleResolveRebaseConflict,
  };
}
