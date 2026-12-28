import { Effect } from "effect";
import type { AgentSessionOperationPolicy } from "../agent-session-operation-policy";

const unexpected = () => Effect.die(new Error("Unexpected session operation policy call."));

/** A policy that runs each operation as it is. A member that the test does not override dies. */
export const operationPolicyStub = (
  overrides: Partial<AgentSessionOperationPolicy> = {},
): AgentSessionOperationPolicy => ({
  run: (_ref, _operation, work) => work,
  runSend: (_ref, work) => work,
  validateRef: unexpected,
  prepareForkSource: unexpected,
  prepareDelivery: unexpected,
  prepareSend: unexpected,
  prepareResume: unexpected,
  prepareModelUpdate: unexpected,
  recordAcceptedMessage: unexpected,
  recordAcceptedGoal: unexpected,
  ...overrides,
});
