import type { AcceptedAgentUserMessage, SendAgentUserMessageInput } from "@openducktor/core";
import { serializeAgentUserMessagePartsToText } from "@openducktor/core";

export { AgentRuntimeTestAdapter } from "../../test-support/agent-runtime-test-adapter";
export { sessionMessagesToArray } from "../../test-support/session-message-test-helpers";
export { setupOrchestratorOperationsTestEnvironment } from "./use-agent-orchestrator-operations.test-environment";
export {
  BUILD_SELECTION,
  persistedSessionFixture,
  taskFixture,
  unavailableBuildTaskFixture,
} from "./use-agent-orchestrator-operations.test-fixtures";
export {
  createAgentSessionLiveSnapshotFixture,
  createHookHarness,
  createLiveSessionStreamFixture,
  createTestDependencies,
  listHarnessSessions,
} from "./use-agent-orchestrator-operations.test-harness";

export const acceptedUserMessageForInput = (
  input: SendAgentUserMessageInput,
): AcceptedAgentUserMessage => ({
  type: "user_message",
  externalSessionId: input.externalSessionId,
  timestamp: "2026-02-22T08:00:01.000Z",
  messageId: "accepted-user-message",
  message: serializeAgentUserMessagePartsToText(input.parts),
  parts: [],
  state: "read",
});
