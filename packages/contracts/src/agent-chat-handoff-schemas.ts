import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";
import { agentSessionLiveRefSchema, agentModelSelectionSchema } from "./agent-session-schemas";
import { agentRoleSchema } from "./agent-workflow-schemas";
import { runtimeKindSchema } from "./agent-runtime-schemas";
import { runtimeProfileIdSchema } from "./runtime-profile-schemas";
import { workspaceRefSchema } from "./workspace-id-schemas";

const id = z.string().trim().min(1);
export const handoffNativeSessionSchema = agentSessionLiveRefSchema
  .omit({ runnerId: true, workspaceId: true })
  .extend({ runtimeProfileId: runtimeProfileIdSchema.optional() });
export type HandoffNativeSession = z.infer<typeof handoffNativeSessionSchema>;

export const workspaceChatRefSchema = workspaceRefSchema.extend({
  kind: z.literal("workspace_session"),
  sessionId: id,
});
export const taskChatRefSchema = workspaceRefSchema.extend({
  kind: z.literal("task_session"),
  taskId: id,
  role: agentRoleSchema,
  first: handoffNativeSessionSchema,
});
export const agentChatRefSchema = z.discriminatedUnion("kind", [
  workspaceChatRefSchema,
  taskChatRefSchema,
]);
export type AgentChatRef = z.infer<typeof agentChatRefSchema>;

export const handoffTargetSchema = z.strictObject({
  chat: agentChatRefSchema,
  expectedActive: handoffNativeSessionSchema,
  destination: agentModelSelectionSchema.extend({ runtimeKind: runtimeKindSchema }),
  submissionId: id,
});
export type HandoffTarget = z.infer<typeof handoffTargetSchema>;

export const handoffLinkSchema = z.strictObject({
  /** The runner of both sessions. */
  runnerId: runnerIdSchema,
  from: handoffNativeSessionSchema,
  to: handoffNativeSessionSchema,
  firstMessageId: id,
  partialHistory: z.boolean(),
});
export type HandoffLink = z.infer<typeof handoffLinkSchema>;

export const chatHandoffReadSchema = z.strictObject({ links: z.array(handoffLinkSchema) });
export type ChatHandoffRead = z.infer<typeof chatHandoffReadSchema>;

export const handoffContextPrefixSchema = z.strictObject({
  version: z.literal(1),
  utf8Bytes: z.number().int().positive(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
export type HandoffContextPrefix = z.infer<typeof handoffContextPrefixSchema>;

/** Prepared by the host and passed only to the native send implementation. */
export type NativeHandoffInput = { admissionId: string; historyPrefix: string | null };
