import type { AgentOperationsContextValue } from "../types/session-slices";

const unexpectedOperation = (name: string) => async (): Promise<never> => {
  throw new Error(`Unexpected ${name}`);
};

/** Agent operations that fail when a test calls an operation that it did not override. */
export const createAgentOperationsFixture = (
  overrides: Partial<AgentOperationsContextValue> = {},
): AgentOperationsContextValue => ({
  describeGeneratedImages: unexpectedOperation("describeGeneratedImages"),
  beginGeneratedImageBatch: unexpectedOperation("beginGeneratedImageBatch"),
  releaseGeneratedImageBatch: unexpectedOperation("releaseGeneratedImageBatch"),
  readGeneratedImage: unexpectedOperation("readGeneratedImage"),
  readSessionTodos: unexpectedOperation("readSessionTodos"),
  readSessionHistory: unexpectedOperation("readSessionHistory"),
  readSessionHistoryPage: unexpectedOperation("readSessionHistoryPage"),
  readSessionSubagentHistory: unexpectedOperation("readSessionSubagentHistory"),
  readSessionToolPart: unexpectedOperation("readSessionToolPart"),
  loadAgentSessionHistory: unexpectedOperation("loadAgentSessionHistory"),
  loadEarlierAgentSessionHistory: unexpectedOperation("loadEarlierAgentSessionHistory"),
  loadAgentSessionContext: unexpectedOperation("loadAgentSessionContext"),
  sendAgentMessage: unexpectedOperation("sendAgentMessage"),
  manageAgentMessageQueue: unexpectedOperation("manageAgentMessageQueue"),
  stopAgentSession: unexpectedOperation("stopAgentSession"),
  continueInterruptedTurn: unexpectedOperation("continueInterruptedTurn"),
  cancelUsageLimitAutoResume: unexpectedOperation("cancelUsageLimitAutoResume"),
  updateAgentSessionModel: unexpectedOperation("updateAgentSessionModel"),
  replyAgentApproval: unexpectedOperation("replyAgentApproval"),
  answerAgentQuestion: unexpectedOperation("answerAgentQuestion"),
  allowDeniedAction: unexpectedOperation("allowDeniedAction"),
  ...overrides,
});
