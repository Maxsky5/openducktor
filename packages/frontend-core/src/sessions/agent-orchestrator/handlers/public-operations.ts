import type {
  AgentEnginePort,
  AgentSessionHistoryMessage,
  AgentSessionHistoryPage,
  AgentSessionTodoItem,
  LoadAgentSessionHistoryInput,
  LoadAgentSessionHistoryPageInput,
  PolicyBoundSessionRef,
} from "@openducktor/core";
import type { ClientFeedback } from "../../../platform/client-feedback";
import { errorMessage } from "../../../lib/errors";
import type {
  AgentSessionContextLoadTarget,
  AgentSessionIdentity,
  AgentSessionState,
} from "../../../types/agent-orchestrator";
import type { AgentOperationsContextValue } from "../../../types/session-slices";

type SessionActions = Pick<
  AgentOperationsContextValue,
  | "sendAgentMessage"
  | "manageAgentMessageQueue"
  | "stopAgentSession"
  | "continueInterruptedTurn"
  | "cancelUsageLimitAutoResume"
  | "updateAgentSessionModel"
  | "replyAgentApproval"
  | "answerAgentQuestion"
  | "allowDeniedAction"
>;

type CreatePublicOperationsArgs = {
  agentEngine: Pick<
    AgentEnginePort,
    | "loadSessionTodos"
    | "loadSessionHistory"
    | "loadSessionHistoryPage"
    | "loadSessionSubagentHistory"
    | "loadSessionToolPart"
    | "describeGeneratedImages"
    | "readGeneratedImage"
    | "beginGeneratedImageBatch"
    | "releaseGeneratedImageBatch"
  >;
  sessionActions: SessionActions;
  feedback: ClientFeedback;
  loadAgentSessionHistory: (session: AgentSessionIdentity) => Promise<AgentSessionState | null>;
  loadEarlierAgentSessionHistory: (
    session: AgentSessionIdentity,
  ) => Promise<AgentSessionState | null>;
  loadAgentSessionContext: (session: AgentSessionContextLoadTarget) => Promise<void>;
};

const withErrorFeedback = async <T>(
  feedback: ClientFeedback,
  title: string,
  operation: () => Promise<T>,
): Promise<T> => {
  try {
    return await operation();
  } catch (error) {
    feedback.show("error", title, {
      description: errorMessage(error),
    });
    throw error;
  }
};

export const createOrchestratorPublicOperations = ({
  agentEngine,
  sessionActions,
  feedback,
  loadAgentSessionHistory,
  loadEarlierAgentSessionHistory,
  loadAgentSessionContext,
}: CreatePublicOperationsArgs): AgentOperationsContextValue => ({
  describeGeneratedImages: (input) => agentEngine.describeGeneratedImages(input),
  beginGeneratedImageBatch: (input) => agentEngine.beginGeneratedImageBatch(input),
  releaseGeneratedImageBatch: (input) => agentEngine.releaseGeneratedImageBatch(input),
  readGeneratedImage: (input) => agentEngine.readGeneratedImage(input),
  readSessionTodos: (session: PolicyBoundSessionRef): Promise<AgentSessionTodoItem[]> =>
    agentEngine.loadSessionTodos(session),
  readSessionHistory: (
    session: LoadAgentSessionHistoryInput,
  ): Promise<AgentSessionHistoryMessage[]> => agentEngine.loadSessionHistory(session),
  readSessionHistoryPage: (
    session: LoadAgentSessionHistoryPageInput,
  ): Promise<AgentSessionHistoryPage> => agentEngine.loadSessionHistoryPage(session),
  readSessionSubagentHistory: (input) => agentEngine.loadSessionSubagentHistory(input),
  readSessionToolPart: (input) => agentEngine.loadSessionToolPart(input),
  loadAgentSessionHistory,
  loadEarlierAgentSessionHistory,
  loadAgentSessionContext,
  sendAgentMessage: sessionActions.sendAgentMessage,
  manageAgentMessageQueue: sessionActions.manageAgentMessageQueue,
  stopAgentSession: (session): Promise<void> =>
    withErrorFeedback(feedback, "Could not stop session", () =>
      sessionActions.stopAgentSession(session),
    ),
  continueInterruptedTurn: sessionActions.continueInterruptedTurn,
  // The notice shows a failure, because only it offers the cancel.
  cancelUsageLimitAutoResume: sessionActions.cancelUsageLimitAutoResume,
  // The caller reports a failure, because a send waits for this update and shows its own error.
  updateAgentSessionModel: sessionActions.updateAgentSessionModel,
  replyAgentApproval: sessionActions.replyAgentApproval,
  answerAgentQuestion: sessionActions.answerAgentQuestion,
  // The row shows a failure next to its Allow button.
  allowDeniedAction: sessionActions.allowDeniedAction,
});
