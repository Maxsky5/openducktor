/** Who sent a message that the user did not type through the composer. */
export type AgentMessageSender =
  | { kind: "session"; sessionId: string; link: string; displayName: string }
  | { kind: "tools" };
