export type PendingHandoffSend = {
  kind: "handoff_pending";
  settled: Promise<boolean>;
};

export type AgentChatSendResult = boolean | PendingHandoffSend;
