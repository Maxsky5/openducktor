import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";
import type { SchemaCommandContract } from "./schema-command-contract";
import {
  claudeToolCatalogInputSchema,
  claudeToolCatalogSchema,
} from "./claude-tool-catalog-schemas";
import {
  agentFileDiffsSchema,
  agentFileStatusesSchema,
  agentSessionHistoryPageSchema,
  agentSessionHistorySchema,
  agentSessionTodosSchema,
} from "./agent-engine-schemas";
import { agentFileReferenceSchema, agentToolPartSchema } from "./agent-session-event-schemas";
import { knownRuntimeKindSchema } from "./runtime-kind-schemas";
import { runtimeProfileIdSchema } from "./runtime-profile-schemas";
import {
  agentTextGenerationInputSchema,
  agentTextGenerationResultSchema,
} from "./agent-text-generation-schemas";
import {
  agentModelSelectionSchema,
  agentSessionLiveRefSchema,
  agentSessionScopeSchema,
  runtimeWorkingDirectoryRefSchema,
} from "./agent-session-schemas";
import { codexEffectivePolicySchema, type CodexEffectivePolicy } from "./config-schemas";
import {
  agentRuntimeCatalogSchema,
  agentRuntimeLoadCatalogInputSchema,
} from "./runtime-catalog-schemas";
import { sessionLiveMcpServersResponseSchema } from "./session-mcp-schemas";

export const agentRuntimePreviewModelsInputSchema = z
  .object({
    runnerId: runnerIdSchema,
    /** The folder on the runner. It can be a repository that is not a workspace yet. */
    repoPath: z.string().trim().min(1),
    runtimeKind: knownRuntimeKindSchema,
    runtimeProfileId: runtimeProfileIdSchema.optional(),
  })
  .strict();
export type AgentRuntimePreviewModelsInput = z.infer<typeof agentRuntimePreviewModelsInputSchema>;

const opencodePolicySchema = z.object({ kind: z.literal("opencode") }).strict();
const claudePolicySchema = z.object({ kind: z.literal("claude") }).strict();
const antigravityPolicySchema = z.object({ kind: z.literal("antigravity") }).strict();
const codexPolicySchema = z
  .object({
    kind: z.literal("codex"),
    policy: codexEffectivePolicySchema.transform((policy): CodexEffectivePolicy => {
      const { adjustmentReason, ...fields } = policy;
      return adjustmentReason === undefined ? fields : { ...fields, adjustmentReason };
    }),
  })
  .strict();

export const agentSessionRuntimePolicySchema = z.discriminatedUnion("kind", [
  opencodePolicySchema,
  claudePolicySchema,
  codexPolicySchema,
  antigravityPolicySchema,
]);
export type AgentSessionRuntimePolicy = z.infer<typeof agentSessionRuntimePolicySchema>;

const runtimePolicyBindings = [
  { runtimeKind: z.literal("opencode"), runtimePolicy: opencodePolicySchema },
  { runtimeKind: z.literal("claude"), runtimePolicy: claudePolicySchema },
  { runtimeKind: z.literal("codex"), runtimePolicy: codexPolicySchema },
  { runtimeKind: z.literal("antigravity"), runtimePolicy: antigravityPolicySchema },
] as const;

export const agentRuntimePolicyBindingSchema = z.discriminatedUnion("runtimeKind", [
  z.object(runtimePolicyBindings[0]).strict(),
  z.object(runtimePolicyBindings[1]).strict(),
  z.object(runtimePolicyBindings[2]).strict(),
  z.object(runtimePolicyBindings[3]).strict(),
]);
export type AgentRuntimePolicyBinding = z.infer<typeof agentRuntimePolicyBindingSchema>;

const policyBoundSessionFields = {
  ...agentSessionLiveRefSchema.shape,
  sessionScope: agentSessionScopeSchema.optional(),
  model: agentModelSelectionSchema.optional(),
  systemPrompt: z.string().optional(),
};

export const policyBoundSessionRefSchema = z.discriminatedUnion("runtimeKind", [
  z.object({ ...policyBoundSessionFields, ...runtimePolicyBindings[0] }).strict(),
  z.object({ ...policyBoundSessionFields, ...runtimePolicyBindings[1] }).strict(),
  z.object({ ...policyBoundSessionFields, ...runtimePolicyBindings[2] }).strict(),
  z.object({ ...policyBoundSessionFields, ...runtimePolicyBindings[3] }).strict(),
]);
export type PolicyBoundSessionRef = z.infer<typeof policyBoundSessionRefSchema>;

export const agentSessionHistorySystemPromptContextSchema = z
  .object({
    systemPrompt: z.string(),
    startedAt: z.string().trim().min(1),
  })
  .strict();
export type AgentSessionHistorySystemPromptContext = z.infer<
  typeof agentSessionHistorySystemPromptContextSchema
>;

const historyFields = {
  ...policyBoundSessionFields,
  systemPromptContext: agentSessionHistorySystemPromptContextSchema.optional(),
  limit: z.number().int().positive().optional(),
};
export const agentRuntimeLoadSessionHistoryInputSchema = z.discriminatedUnion("runtimeKind", [
  z.object({ ...historyFields, ...runtimePolicyBindings[0] }).strict(),
  z.object({ ...historyFields, ...runtimePolicyBindings[1] }).strict(),
  z.object({ ...historyFields, ...runtimePolicyBindings[2] }).strict(),
  z.object({ ...historyFields, ...runtimePolicyBindings[3] }).strict(),
]);
export type AgentRuntimeLoadSessionHistoryInput = z.infer<
  typeof agentRuntimeLoadSessionHistoryInputSchema
>;
const historyCommandFields = {
  ...historyFields,
  /**
   * `on_demand` cuts long tool strings and marks the cut details in `detailsOmitted`. A remote
   * client sends it only to a host with `REMOTE_HISTORY_TOOL_DETAILS_CAPABILITY`.
   */
  toolDetails: z.literal("on_demand").optional(),
  /**
   * `subagents` returns only the messages that hold subagent parts or runs, with only those parts.
   * Omit it for the full history. A remote client sends it only to a host with
   * `REMOTE_HISTORY_SUBAGENTS_CAPABILITY`.
   */
  content: z.literal("subagents").optional(),
};
/**
 * The wire input of `agent_runtime_load_session_history`. Runtime adapters never see `toolDetails`
 * or `content`.
 */
export const agentRuntimeLoadSessionHistoryCommandInputSchema = z.discriminatedUnion(
  "runtimeKind",
  [
    z.object({ ...historyCommandFields, ...runtimePolicyBindings[0] }).strict(),
    z.object({ ...historyCommandFields, ...runtimePolicyBindings[1] }).strict(),
    z.object({ ...historyCommandFields, ...runtimePolicyBindings[2] }).strict(),
    z.object({ ...historyCommandFields, ...runtimePolicyBindings[3] }).strict(),
  ],
);
const historyPageCommandFields = {
  ...historyFields,
  /** When false, omits the synthetic system prompt message. Defaults to true. */
  includeSystemPrompt: z.boolean().optional(),
  /** Exclusive cursor: returns messages strictly before this message ID. Omit for the latest page. */
  beforeMessageId: z.string().trim().min(1).optional(),
  /** Target UTF-8 JSON byte budget for the returned compacted messages. */
  maxBytes: z.number().int().positive().optional(),
};
/** The wire input of `agent_runtime_load_session_history_page`. */
export const agentRuntimeLoadSessionHistoryPageCommandInputSchema = z.discriminatedUnion(
  "runtimeKind",
  [
    z.object({ ...historyPageCommandFields, ...runtimePolicyBindings[0] }).strict(),
    z.object({ ...historyPageCommandFields, ...runtimePolicyBindings[1] }).strict(),
    z.object({ ...historyPageCommandFields, ...runtimePolicyBindings[2] }).strict(),
    z.object({ ...historyPageCommandFields, ...runtimePolicyBindings[3] }).strict(),
  ],
);
export type AgentRuntimeLoadSessionHistoryPageInput = z.infer<
  typeof agentRuntimeLoadSessionHistoryPageCommandInputSchema
>;
const toolPartFields = {
  ...policyBoundSessionFields,
  partId: z.string().trim().min(1),
  callId: z.string(),
};
export const agentRuntimeLoadSessionToolPartInputSchema = z.discriminatedUnion("runtimeKind", [
  z.object({ ...toolPartFields, ...runtimePolicyBindings[0] }).strict(),
  z.object({ ...toolPartFields, ...runtimePolicyBindings[1] }).strict(),
  z.object({ ...toolPartFields, ...runtimePolicyBindings[2] }).strict(),
  z.object({ ...toolPartFields, ...runtimePolicyBindings[3] }).strict(),
]);
export type AgentRuntimeLoadSessionToolPartInput = z.infer<
  typeof agentRuntimeLoadSessionToolPartInputSchema
>;
export const agentRuntimeLoadSessionDiffInputSchema = agentSessionLiveRefSchema.extend({
  runtimeHistoryAnchor: z.string().trim().min(1).optional(),
});
export type AgentRuntimeLoadSessionDiffInput = z.infer<
  typeof agentRuntimeLoadSessionDiffInputSchema
>;
export const agentRuntimeSearchFilesInputSchema = runtimeWorkingDirectoryRefSchema.extend({
  query: z.string(),
});
export type AgentRuntimeSearchFilesInput = z.infer<typeof agentRuntimeSearchFilesInputSchema>;
export const AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS = {
  claudeToolCatalog: {
    command: "agent_runtime_claude_tool_catalog",
    inputSchema: claudeToolCatalogInputSchema,
    responseSchema: claudeToolCatalogSchema,
  },
  generateText: {
    command: "agent_runtime_generate_text",
    inputSchema: agentTextGenerationInputSchema,
    responseSchema: agentTextGenerationResultSchema,
  },
  previewModels: {
    command: "agent_runtime_preview_models",
    inputSchema: agentRuntimePreviewModelsInputSchema,
    responseSchema: agentRuntimeCatalogSchema,
  },
  loadCatalog: {
    command: "agent_runtime_load_catalog",
    inputSchema: agentRuntimeLoadCatalogInputSchema,
    responseSchema: agentRuntimeCatalogSchema,
  },
  searchFiles: {
    command: "agent_runtime_search_files",
    inputSchema: agentRuntimeSearchFilesInputSchema,
    responseSchema: z.array(agentFileReferenceSchema),
  },
  loadSessionHistory: {
    command: "agent_runtime_load_session_history",
    inputSchema: agentRuntimeLoadSessionHistoryCommandInputSchema,
    responseSchema: agentSessionHistorySchema,
  },
  loadSessionHistoryPage: {
    command: "agent_runtime_load_session_history_page",
    inputSchema: agentRuntimeLoadSessionHistoryPageCommandInputSchema,
    responseSchema: agentSessionHistoryPageSchema,
  },
  loadSessionToolPart: {
    command: "agent_runtime_load_session_tool_part",
    inputSchema: agentRuntimeLoadSessionToolPartInputSchema,
    responseSchema: agentToolPartSchema,
  },
  loadSessionTodos: {
    command: "agent_runtime_load_session_todos",
    inputSchema: policyBoundSessionRefSchema,
    responseSchema: agentSessionTodosSchema,
  },
  loadSessionMcpServers: {
    command: "agent_runtime_load_session_mcp_servers",
    inputSchema: agentSessionLiveRefSchema,
    responseSchema: sessionLiveMcpServersResponseSchema,
  },
  loadSessionDiff: {
    command: "agent_runtime_load_session_diff",
    inputSchema: agentRuntimeLoadSessionDiffInputSchema,
    responseSchema: agentFileDiffsSchema,
  },
  fileStatus: {
    command: "agent_runtime_file_status",
    inputSchema: runtimeWorkingDirectoryRefSchema,
    responseSchema: agentFileStatusesSchema,
  },
} as const satisfies Record<string, SchemaCommandContract>;

type Contract =
  (typeof AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS)[keyof typeof AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS];
export type AgentRuntimeQueryCommandName = Contract["command"];
