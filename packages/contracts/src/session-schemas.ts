import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";
import { workspaceIdSchema } from "./workspace-id-schemas";
import {
  runtimeApprovalReplyOutcomeSchema,
  runtimeApprovalRequestTypeSchema,
  runtimeKindSchema,
} from "./agent-runtime-schemas";
import { agentToolDataSchema } from "./agent-session-event-schemas";
import { agentRoleSchema } from "./agent-workflow-schemas";
import { chatHandoffReadSchema } from "./agent-chat-handoff-schemas";
import { runtimeProfileIdSchema } from "./runtime-profile-schemas";
import { sessionMcpServerOverridesSchema } from "./session-mcp-schemas";

type ZodSchemaFields = Parameters<typeof z.object>[0];

export const agentSessionStatusSchema = z.enum(["starting", "running", "idle", "error", "stopped"]);
export type AgentSessionStatus = z.infer<typeof agentSessionStatusSchema>;

export const agentSessionRoleSchema = agentRoleSchema;
export type AgentSessionRole = z.infer<typeof agentSessionRoleSchema>;

const optionalFromNullable = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => (value === null ? undefined : value), schema.optional());

const nonEmptyStringSchema = z.string().trim().min(1);

export const agentSessionModelSelectionSchema = z.object({
  runtimeKind: runtimeKindSchema,
  runtimeProfileId: optionalFromNullable(runtimeProfileIdSchema),
  providerId: z.string(),
  modelId: z.string(),
  variant: optionalFromNullable(z.string()),
  profileId: optionalFromNullable(z.string()),
  speed: optionalFromNullable(z.string().min(1)),
});
export type AgentSessionModelSelection = z.infer<typeof agentSessionModelSelectionSchema>;

export const agentSessionApprovalMutationSchema = z.enum(["mutating", "read_only", "unknown"]);
export type AgentSessionApprovalMutation = z.infer<typeof agentSessionApprovalMutationSchema>;

export const agentSessionApprovalRequestSchema = z.object({
  requestId: z.string(),
  requestType: runtimeApprovalRequestTypeSchema,
  title: z.string(),
  summary: z.string().optional(),
  details: z.string().optional(),
  affectedPaths: z.array(z.string()).optional(),
  command: z
    .object({
      command: z.string(),
      workingDirectory: z.string().optional(),
    })
    .optional(),
  action: z
    .object({
      name: z.string(),
      description: z.string().optional(),
    })
    .optional(),
  tool: z
    .object({
      name: z.string(),
      title: z.string().optional(),
      input: agentToolDataSchema.optional(),
    })
    .optional(),
  mutation: agentSessionApprovalMutationSchema.optional(),
  supportedReplyOutcomes: z.array(runtimeApprovalReplyOutcomeSchema).optional(),
  metadata: agentToolDataSchema.optional(),
});
export type AgentSessionApprovalRequest = z.infer<typeof agentSessionApprovalRequestSchema>;

export const agentSessionQuestionOptionSchema = z.object({
  label: z.string(),
  description: z.string(),
});
export type AgentSessionQuestionOption = z.infer<typeof agentSessionQuestionOptionSchema>;

export const agentSessionQuestionItemSchema = z.object({
  header: z.string(),
  question: z.string(),
  options: z.array(agentSessionQuestionOptionSchema).default([]),
  multiple: z.boolean().optional(),
  custom: z.boolean().optional(),
});
export type AgentSessionQuestionItem = z.infer<typeof agentSessionQuestionItemSchema>;

export const agentSessionQuestionRequestSchema = z.object({
  requestId: z.string(),
  questions: z.array(agentSessionQuestionItemSchema).default([]),
});
export type AgentSessionQuestionRequest = z.infer<typeof agentSessionQuestionRequestSchema>;

const agentSessionRecordFields = {
  externalSessionId: nonEmptyStringSchema,
  role: agentSessionRoleSchema,
  startedAt: z.string(),
  lastActivityAt: z.number().int().nonnegative().optional(),
  runtimeKind: runtimeKindSchema,
  runtimeProfileId: optionalFromNullable(runtimeProfileIdSchema),
  /** The runner that runs the session. */
  runnerId: runnerIdSchema,
  workingDirectory: nonEmptyStringSchema,
  handoff: chatHandoffReadSchema.optional(),
  selectedModel: z.preprocess(
    (value) => (value === undefined ? null : value),
    agentSessionModelSelectionSchema.nullable(),
  ),
  mcpServerOverrides: sessionMcpServerOverridesSchema.optional(),
} satisfies ZodSchemaFields;

export const agentSessionRecordSchema = z.object(agentSessionRecordFields);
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
