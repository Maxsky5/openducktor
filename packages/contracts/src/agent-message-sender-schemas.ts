import { z } from "zod";

/** Who sent a message that the user did not type through the composer. */
export const agentMessageSenderSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("session"),
    sessionId: z.string(),
    link: z.string(),
    displayName: z.string(),
  }),
  z.strictObject({ kind: z.literal("tools") }),
]);
export type AgentMessageSender = z.infer<typeof agentMessageSenderSchema>;
