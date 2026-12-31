import type { WorkspaceRef } from "@openducktor/contracts";
import type { AgentEnginePort } from "@openducktor/core";
import type { ClientFeedback } from "../../../platform/client-feedback";
import type { AgentMessageQueuesStore } from "../../agent-message-queues-store";
import type { AgentSessionsStore } from "../../agent-sessions-store";
import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";
import type { UpdateSession } from "../events/session-event-types";
import type { SessionTurnState } from "../support/session-turn-state";
import { createWaitingSends } from "../support/waiting-sends";
import type { PendingInputActionDependencies } from "./pending-input-actions";
import { createPendingInputActions } from "./pending-input-actions";
import { createContinueInterruptedTurn } from "./continue-interrupted-turn";
import { createCancelUsageLimitAutoResume } from "./cancel-usage-limit-auto-resume";
import { createManageAgentMessageQueue } from "./message-queue-actions";
import { createSendAgentMessage } from "./send-agent-message";
import { createSessionModelActions } from "./session-model-actions";
import { createStopAgentSession } from "./stop-session";
import { createRefreshStoppedWorkflowSession } from "./workflow-session-operation-policy";

type SessionActionsDependencies = {
  feedback: ClientFeedback;
  workspaceId: string | null;
  adapter: AgentEnginePort;
  messageQueues: AgentMessageQueuesStore;
  readSessionSnapshot: (identity: AgentSessionIdentity) => AgentSessionState | null;
  readSubmissionOutcome: AgentSessionsStore["getSubmissionOutcome"];
  sessionTurnState: SessionTurnState;
  updateSession: UpdateSession;
  closeBackgroundQuestions: PendingInputActionDependencies["closeBackgroundQuestions"];
  liveSessionHost: PendingInputActionDependencies["liveSessionHost"];
  refreshTaskData: (scope: WorkspaceRef, taskIdOrIds?: string | string[]) => Promise<void>;
  invalidateSessionStopQueries: (input: { workspaceId: string; taskId: string }) => Promise<void>;
  whenSessionStarted: (session: AgentSessionIdentity) => Promise<void>;
};

export const createAgentSessionActions = ({
  feedback,
  workspaceId,
  adapter,
  messageQueues,
  readSessionSnapshot,
  readSubmissionOutcome,
  sessionTurnState,
  updateSession,
  closeBackgroundQuestions,
  liveSessionHost,
  refreshTaskData,
  invalidateSessionStopQueries,
  whenSessionStarted,
}: SessionActionsDependencies) => {
  const waitingSends = createWaitingSends();
  const modelActions = createSessionModelActions({
    waitingSends,
    whenSessionStarted,
    workspaceId,
    adapter,
    readSessionSnapshot,
    updateSession,
  });

  const sendAgentMessage = createSendAgentMessage({
    waitingSends,
    feedback,
    workspaceId,
    adapter,
    messageQueues,
    readSessionSnapshot,
    readSubmissionOutcome,
    updateSession,
    turnMetadata: sessionTurnState.metadata,
    clearSessionTurnState: sessionTurnState.clearSession,
    recordTurnUserMessageTimestamp: sessionTurnState.timing.recordTurnUserMessageTimestamp,
    settleModelUpdates: modelActions.settleModelUpdates,
  });

  const manageAgentMessageQueue = createManageAgentMessageQueue({
    workspaceId,
    adapter,
    messageQueues,
    readSessionSnapshot,
    updateSession,
  });

  const refreshStoppedWorkflowSession = createRefreshStoppedWorkflowSession({
    invalidateSessionStopQueries,
    refreshTaskData,
  });

  const stopAgentSession = createStopAgentSession({
    waitingSends,
    workspaceId,
    adapter,
    readSessionSnapshot,
    updateSession,
    clearSessionTurnState: sessionTurnState.clearSession,
    refreshStoppedWorkflowSession,
  });

  const continueInterruptedTurn = createContinueInterruptedTurn({
    workspaceId,
    adapter,
    readSessionSnapshot,
    settleModelUpdates: modelActions.settleModelUpdates,
  });

  const cancelUsageLimitAutoResume = createCancelUsageLimitAutoResume({
    workspaceId,
    adapter,
    readSessionSnapshot,
  });

  const pendingInputActions = createPendingInputActions({
    workspaceId,
    liveSessionHost,
    readSessionSnapshot,
    updateSession,
    closeBackgroundQuestions,
    turnMetadata: sessionTurnState.metadata,
    recordTurnUserMessageTimestamp: sessionTurnState.timing.recordTurnUserMessageTimestamp,
    readTurnUserMessageStartedAtMs: sessionTurnState.timing.readTurnUserMessageStartedAtMs,
  });

  return {
    sendAgentMessage,
    manageAgentMessageQueue,
    stopAgentSession,
    continueInterruptedTurn,
    cancelUsageLimitAutoResume,
    updateAgentSessionModel: modelActions.updateAgentSessionModel,
    replyAgentApproval: pendingInputActions.replyAgentApproval,
    answerAgentQuestion: pendingInputActions.answerAgentQuestion,
    allowDeniedAction: pendingInputActions.allowDeniedAction,
  };
};
