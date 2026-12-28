import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";
import { nullableToOptional } from "./string-schemas";
import { workspaceIdSchema } from "./workspace-id-schemas";
import { runtimeKindSchema } from "./agent-runtime-schemas";
import { agentRoleSchema } from "./agent-workflow-schemas";
import { chatHandoffReadSchema } from "./agent-chat-handoff-schemas";
import { runtimeProfileIdSchema } from "./runtime-profile-schemas";
import { sessionMcpServerOverridesSchema } from "./session-mcp-schemas";

const nonEmptyStringSchema = z.string().trim().min(1);

export const agentSessionModelSelectionSchema = z.object({
  runtimeKind: runtimeKindSchema,
  runtimeProfileId: nullableToOptional(runtimeProfileIdSchema),
  providerId: z.string(),
  modelId: z.string(),
  variant: nullableToOptional(z.string()),
  profileId: nullableToOptional(z.string()),
  speed: nullableToOptional(z.string().min(1)),
});
export type AgentSessionModelSelection = z.infer<typeof agentSessionModelSelectionSchema>;

export const agentSessionRecordSchema = z.object({
  externalSessionId: nonEmptyStringSchema,
  role: agentRoleSchema,
  startedAt: z.string(),
  lastActivityAt: z.number().int().nonnegative().optional(),
  runtimeKind: runtimeKindSchema,
  runtimeProfileId: nullableToOptional(runtimeProfileIdSchema),
  /** The runner that runs the session. */
  runnerId: runnerIdSchema,
  workingDirectory: nonEmptyStringSchema,
  handoff: chatHandoffReadSchema.optional(),
  selectedModel: z.preprocess(
    (value) => (value === undefined ? null : value),
    agentSessionModelSelectionSchema.nullable(),
  ),
  mcpServerOverrides: sessionMcpServerOverridesSchema.optional(),
});
export type AgentSessionRecord = z.infer<typeof agentSessionRecordSchema>;
export type AgentSessionIdentity = Pick<
  AgentSessionRecord,
  "runnerId" | "externalSessionId" | "runtimeKind" | "workingDirectory"
>;

export const taskAgentSessionsSchema = z.object({
  taskId: nonEmptyStringSchema,
  agentSessions: z.array(agentSessionRecordSchema),
});
export type TaskAgentSessions = z.infer<typeof taskAgentSessionsSchema>;

export const agentSessionStopTargetSchema = z.object({
  workspaceId: workspaceIdSchema,
  runnerId: runnerIdSchema,
  taskId: nonEmptyStringSchema,
  externalSessionId: nonEmptyStringSchema,
  runtimeKind: runtimeKindSchema,
  workingDirectory: nonEmptyStringSchema,
});
export type AgentSessionStopTarget = z.infer<typeof agentSessionStopTargetSchema>;
