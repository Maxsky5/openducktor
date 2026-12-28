import type { AgentRuntimeTestAdapter } from "../../../test-support/agent-runtime-test-adapter";
import type {
  AgentEnginePort,
  ResumeAgentSessionInput,
  SendAgentUserMessageInput,
} from "@openducktor/core";

const requireOpenCodeRuntime = (runtimeKind: string): void => {
  if (runtimeKind !== "opencode") {
    throw new Error(`OpenCode test adapter received runtime '${runtimeKind}'.`);
  }
};

const openCodeRuntimePolicy = {
  runtimeKind: "opencode",
  runtimePolicy: { kind: "opencode" },
} as const;

const bindResumeInput = (
  input: Parameters<AgentEnginePort["resumeSession"]>[0],
): ResumeAgentSessionInput => {
  requireOpenCodeRuntime(input.runtimeKind);
  const boundInput: ResumeAgentSessionInput = {
    runnerId: input.runnerId,
    workspaceId: input.workspaceId,
    workingDirectory: input.workingDirectory,
    externalSessionId: input.externalSessionId,
    sessionScope: input.sessionScope,
    ...openCodeRuntimePolicy,
  };
  return boundInput;
};

const bindMessagePart = (
  part: Parameters<AgentEnginePort["submitUserMessage"]>[0]["parts"][number],
): SendAgentUserMessageInput["parts"][number] => {
  if (part.kind !== "attachment") {
    return part;
  }
  const boundPart: Extract<SendAgentUserMessageInput["parts"][number], { kind: "attachment" }> = {
    kind: "attachment",
    attachment: {
      id: part.attachment.id,
      path: part.attachment.path,
      name: part.attachment.name,
      kind: part.attachment.kind,
    },
  };
  if (part.attachment.mime !== undefined) boundPart.attachment.mime = part.attachment.mime;
  return boundPart;
};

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
    parts: input.parts.map(bindMessagePart),
    delivery: input.mode === "steer" ? "steer" : "new_turn",
    ...openCodeRuntimePolicy,
  };

  return boundInput;
};

const validateOpenCodeInput = <Input extends { runtimeKind: string }>(input: Input): Input => {
  requireOpenCodeRuntime(input.runtimeKind);
  return input;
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
  listRuntimeDefinitions: () => adapter.listRuntimeDefinitions(),
  loadRuntimeCatalog: (input) => adapter.loadRuntimeCatalog(validateOpenCodeInput(input)),
  searchFiles: (input) => adapter.searchFiles(validateOpenCodeInput(input)),
  startSession: async () => {
    throw new Error("Unexpected startSession");
  },
  resumeSession: async (input) => ({
    ...(await adapter.resumeSession(bindResumeInput(input))),
    runnerId: input.runnerId,
  }),
  continueInterruptedTurn: async () => {
    throw new Error("Unexpected continueInterruptedTurn");
  },
  releaseSession: (input) => adapter.releaseSession(input),
  forkSession: async () => {
    throw new Error("Unexpected forkSession");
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
  loadSessionDiff: (input) => adapter.loadSessionDiff(validateOpenCodeInput(input)),
  loadFileStatus: (input) => adapter.loadFileStatus(validateOpenCodeInput(input)),
});
