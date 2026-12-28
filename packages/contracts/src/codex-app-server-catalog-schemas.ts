import { z } from "zod";
import { codexAppServerReasoningEffortSchema } from "./codex-app-server-request-schemas";

const codexAppServerReasoningEffortOptionSchema = z.object({
  description: z.string(),
  reasoningEffort: codexAppServerReasoningEffortSchema,
});

const codexAppServerModelSchema = z.object({
  defaultReasoningEffort: codexAppServerReasoningEffortSchema,
  description: z.string(),
  displayName: z.string(),
  hidden: z.boolean(),
  id: z.string(),
  inputModalities: z.array(z.enum(["text", "image", "audio"])),
  isDefault: z.boolean(),
  model: z.string(),
  serviceTiers: z.array(z.object({ id: z.string(), name: z.string(), description: z.string() })),
  supportedReasoningEfforts: z.array(codexAppServerReasoningEffortOptionSchema),
});

export const codexAppServerModelListResponseSchema = z.object({
  data: z.array(codexAppServerModelSchema),
  nextCursor: z.string().nullable(),
});

export type CodexAppServerModelListResponse = z.output<
  typeof codexAppServerModelListResponseSchema
>;

const codexAppServerSkillRecordSchema = z.object({
  name: z.string(),
  path: z.string(),
  scope: z.enum(["user", "repo", "system", "admin"]),
  description: z.string(),
  interface: z.object({ displayName: z.string().nullish() }).optional(),
  enabled: z.boolean(),
  pluginId: z.string().nullable().optional(),
});

export type CodexAppServerSkillRecord = z.output<typeof codexAppServerSkillRecordSchema>;

const codexAppServerSkillCatalogEntrySchema = z.object({
  cwd: z.string(),
  skills: z.array(codexAppServerSkillRecordSchema),
  errors: z.array(z.object({ path: z.string(), message: z.string() })),
});

export const codexAppServerSkillsListResponseSchema = z.object({
  data: z.array(codexAppServerSkillCatalogEntrySchema),
});

export type CodexAppServerSkillsListResponse = z.output<
  typeof codexAppServerSkillsListResponseSchema
>;

const codexAppServerMcpServerStatusSchema = z.object({
  name: z.string(),
  runtimeStatus: z
    .enum([
      "notStarted",
      "starting",
      "connected",
      "authenticationRequired",
      "failed",
      "cancelled",
      "disabled",
    ])
    .nullable(),
  pluginId: z.string().nullable().optional(),
  toolsError: z.string().nullable().optional(),
});

export type CodexAppServerMcpServerStatus = z.output<typeof codexAppServerMcpServerStatusSchema>;

export const codexAppServerMcpServerStatusListResponseSchema = z.object({
  data: z.array(codexAppServerMcpServerStatusSchema),
  nextCursor: z.string().nullable(),
});

export type CodexAppServerMcpServerStatusListResponse = z.output<
  typeof codexAppServerMcpServerStatusListResponseSchema
>;

export const codexAppServerMcpServerOauthLoginResponseSchema = z.object({
  authorizationUrl: z.string(),
  loginId: z.string().nullish(),
});

export type CodexAppServerMcpServerOauthLoginResponse = z.output<
  typeof codexAppServerMcpServerOauthLoginResponseSchema
>;
