import { z } from "zod";
import {
  agentChatRefSchema,
  handoffNativeSessionSchema,
  taskChatRefSchema,
  workspaceChatRefSchema,
} from "./agent-chat-handoff-schemas";
import { agentMessageSubmitResultSchema } from "./agent-message-delivery-schemas";
import {
  agentSessionMessageContentFields,
  refineAgentSessionUserMessageParts,
} from "./agent-session-control-schemas";
import { agentSessionRecordSchema } from "./session-schemas";
import { workspaceRefSchema } from "./workspace-id-schemas";
import { WORKSPACE_SESSION_MANUAL_TITLE_LIMIT } from "./workspace-session-limits";
import { workspaceSessionSchema } from "./workspace-session-schemas";

const id = z.string().trim().min(1);
const fields = {
  id,
  used: z.boolean(),
  readOnly: z.boolean(),
  copy: z.strictObject({ partialHistory: z.boolean() }).optional(),
};
export const sideChatSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...fields,
    kind: taskChatRefSchema.shape.kind,
    parent: taskChatRefSchema,
    records: z.array(agentSessionRecordSchema).min(1),
    title: id,
  }),
  z.strictObject({
    ...fields,
    kind: workspaceChatRefSchema.shape.kind,
    parent: workspaceChatRefSchema,
    record: workspaceSessionSchema,
  }),
]);
export type SideChat = z.infer<typeof sideChatSchema>;

export const sideChatStartSchema = z.strictObject({
  sideChatId: z.uuid().optional(),
  parent: agentChatRefSchema,
  expectedActive: handoffNativeSessionSchema,
  question: z
    .strictObject({ submissionId: id, parts: agentSessionMessageContentFields.parts })
    .superRefine(refineAgentSessionUserMessageParts)
    .refine(
      ({ parts }) => parts.some((part) => part.kind !== "text" || part.text.trim().length > 0),
      "Enter a question or omit it to start an empty side chat.",
    )
    .optional(),
});
export type SideChatStart = z.infer<typeof sideChatStartSchema>;

export const sideChatStartResultSchema = z.strictObject({
  sideChat: sideChatSchema,
  delivery: agentMessageSubmitResultSchema.nullable(),
});
export type SideChatStartResult = z.infer<typeof sideChatStartResultSchema>;

const sideChatRefSchema = workspaceRefSchema.extend({ id });
export const sideChatDiscardUnusedSchema = sideChatRefSchema;
export type SideChatDiscardUnused = z.infer<typeof sideChatDiscardUnusedSchema>;

export const sideChatUpdateTitleSchema = z.discriminatedUnion("action", [
  sideChatRefSchema.extend({
    action: z.literal("rename"),
    title: z.string().trim().min(1).max(WORKSPACE_SESSION_MANUAL_TITLE_LIMIT),
  }),
  sideChatRefSchema.extend({ action: z.literal("regenerate") }),
]);
export type SideChatUpdateTitle = z.infer<typeof sideChatUpdateTitleSchema>;
