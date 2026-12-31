import { OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import type { AgentChatSend } from "../sessions/send/agent-chat.types";
import { type AgentChatSendTarget, useAgentChatSend } from "../sessions/send/use-agent-chat-send";
import { useAgentOperationsContext } from "../sessions/session-contexts";
import type { AgentChatMessage } from "../types/agent-orchestrator";

type AgentChatSendArgs = Parameters<typeof useAgentChatSend>[0];

const NO_MESSAGES: readonly AgentChatMessage[] = [];
const DRAFT_RULES: AgentChatSendArgs["draftRules"] = {
  reusablePrompts: [],
  supportsAttachments: true,
  sessionMentionScope: null,
};

/**
 * Sends through the target of a chat with the shared send rules. By default, the chat has no
 * session and no running work, uses the OpenCode runtime, and sends with the operations context.
 */
export const useAgentChatSendForTarget = (
  target: AgentChatSendTarget,
  overrides: Partial<Omit<AgentChatSendArgs, "target">> = {},
): AgentChatSend => {
  const { sendAgentMessage } = useAgentOperationsContext();
  return useAgentChatSend({
    identity: null,
    runtimeProfileId: undefined,
    workspaceId: "workspace-1",
    runtimeDescriptor: OPENCODE_RUNTIME_DESCRIPTOR,
    modelCatalog: null,
    messages: NO_MESSAGES,
    isSessionWorking: false,
    isWaitingInput: false,
    selectedModelDescriptor: null,
    draftRules: DRAFT_RULES,
    sendAgentMessage,
    ...overrides,
    target,
  });
};

/** The send state of a chat that has no queue and no send in progress. */
export const createAgentChatSendFixture = (
  overrides: Partial<AgentChatSend> = {},
): AgentChatSend => ({
  pendingFirstMessage: null,
  messageQueue: null,
  steerBlockedReason: null,
  runningTurnModel: null,
  typedGoalIsCommand: false,
  onSend: async () => true,
  ...overrides,
});
