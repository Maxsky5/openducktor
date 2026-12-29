import type { AgentRuntimeTestAdapter } from "../../../test-support/agent-runtime-test-adapter";
import type { AgentEnginePort, SendAgentUserMessageInput } from "@openducktor/core";

const requireOpenCodeRuntime = (runtimeKind: string): void => {
  if (runtimeKind !== "opencode") {
    throw new Error(`OpenCode test adapter received runtime '${runtimeKind}'.`);
  }
};

const openCodeRuntimePolicy = {
  runtimeKind: "opencode",
  runtimePolicy: { kind: "opencode" },
} as const;

/** Sends the message straight to the runtime, as the host does for an idle session. */
const bindSendInput = (
  input: Parameters<AgentEnginePort["submitUserMessage"]>[0],
): SendAgentUserMessageInput => {
  requireOpenCodeRuntime(input.runtimeKind);
  const boundInput: SendAgentUserMessageInput = {
    runnerId: input.runnerId,
    workspaceId: input.workspaceId,
    workingDirectory: input.workingDirectory,
    externalSessionId: input.externalSessionId,
    sessionScope: input.sessionScope,
    parts: input.parts,
    delivery: input.mode === "steer" ? "steer" : "new_turn",
    ...openCodeRuntimePolicy,
  };

  return boundInput;
};

const bindPolicyInput = <Input extends { runtimeKind: string }>(input: Input) => {
  requireOpenCodeRuntime(input.runtimeKind);
  return {
    ...input,
    runtimeKind: "opencode",
    runtimePolicy: { kind: "opencode" },
  } as const;
};

export const createOpenCodeAgentEngineTestAdapter = (
  adapter: AgentRuntimeTestAdapter,
): AgentEnginePort => ({
  describeGeneratedImages: async () => {
    throw new Error("Unexpected image metadata read");
  },
  beginGeneratedImageBatch: async () => {
    throw new Error("Unexpected beginGeneratedImageBatch");
  },
  releaseGeneratedImageBatch: async () => {
    throw new Error("Unexpected releaseGeneratedImageBatch");
  },
  readGeneratedImage: async () => {
    throw new Error("OpenCode does not support generated image previews.");
  },
  continueInterruptedTurn: async () => {
    throw new Error("Unexpected continueInterruptedTurn");
  },
  updateSessionModel: (input) =>
    adapter.updateSessionModel({
      runnerId: input.runnerId,
      workspaceId: input.workspaceId,
      runtimeKind: input.runtimeKind,
      workingDirectory: input.workingDirectory,
      externalSessionId: input.externalSessionId,
      model: input.model,
    }),
  submitUserMessage: async (input) => ({
    kind: "accepted",
    acceptedMessage: await adapter.sendUserMessage(bindSendInput(input)),
  }),
  manageMessageQueue: async () => {
    throw new Error("Unexpected manageMessageQueue");
  },
  stopSession: (input) => adapter.stopSession(input),
  cancelUsageLimitAutoResume: async () => {
    throw new Error("Unexpected auto-resume cancel");
  },
  loadSessionHistory: (input) => adapter.loadSessionHistory(bindPolicyInput(input)),
  loadSessionHistoryPage: async () => {
    throw new Error("Unexpected loadSessionHistoryPage");
  },
  loadSessionToolPart: async () => {
    throw new Error("Unexpected loadSessionToolPart");
  },
  loadSessionSubagentHistory: async () => {
    throw new Error("Unexpected loadSessionSubagentHistory");
  },
  loadSessionTodos: (input) => adapter.loadSessionTodos(bindPolicyInput(input)),
});
