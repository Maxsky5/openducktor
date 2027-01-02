import { z, type JSONType } from "zod";
import {
  codexUint32Schema,
  codexUint64Schema,
  codexUsizeSchema,
} from "./codex-app-server-number-schemas";

const codexAppServerJsonValueSchema = z.json();
const codexAppServerJsonObjectSchema = z.record(z.string(), codexAppServerJsonValueSchema);

export const codexAppServerReasoningEffortSchema = z.string().min(1);

const nullableString = z.string().nullable().optional();
const nullableBoolean = z.boolean().nullable().optional();
const nullableUint32 = codexUint32Schema.nullable().optional();
export const codexAppServerThreadGoalStatusSchema = z.enum([
  "active",
  "paused",
  "blocked",
  "usageLimited",
  "budgetLimited",
  "complete",
]);
/** Missing provenance does not supply user authorization. */
const threadGoalMutationOriginSchema = z.enum(["user", "automatic"]);
export const codexAppServerApprovalsReviewerSchema = z.enum([
  "auto_review",
  "guardian_subagent",
  "user",
]);
const sortDirectionSchema = z.enum(["asc", "desc"]);
const turnItemsViewSchema = z.enum(["notLoaded", "summary", "full"]);
const sandboxModeSchema = z.enum(["danger-full-access", "read-only", "workspace-write"]);
export const codexAppServerMultiAgentModeSchema = z.union([
  z.enum(["explicitRequestOnly", "proactive"]),
  z.strictObject({ custom: z.string() }),
]);

export const codexAppServerApprovalPolicySchema = z.union([
  z.enum(["never", "on-request", "untrusted"]),
  z.strictObject({
    granular: z.strictObject({
      mcp_elicitations: z.boolean(),
      request_permissions: z.boolean(),
      rules: z.boolean(),
      sandbox_approval: z.boolean(),
      skill_approval: z.boolean(),
    }),
  }),
]);

export const codexAppServerSandboxPolicySchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("dangerFullAccess") }),
  z.strictObject({
    type: z.literal("externalSandbox"),
    networkAccess: z.enum(["restricted", "enabled"]),
  }),
  z.strictObject({ type: z.literal("readOnly"), networkAccess: z.boolean() }),
  z.strictObject({
    type: z.literal("workspaceWrite"),
    excludeSlashTmp: z.boolean(),
    excludeTmpdirEnvVar: z.boolean(),
    networkAccess: z.boolean(),
    writableRoots: z.array(z.string()),
  }),
]);

const imageDetailSchema = z.enum(["auto", "low", "high", "original"]);

const textElementSchema = z.strictObject({
  byteRange: z.strictObject({ start: codexUsizeSchema, end: codexUsizeSchema }),
  placeholder: z.string().nullable(),
});

export const codexAppServerUserInputSchema = z.union([
  z.strictObject({
    type: z.literal("text"),
    text: z.string(),
    text_elements: z.array(textElementSchema),
  }),
  z.strictObject({
    type: z.literal("image"),
    fileId: z.string(),
    detail: imageDetailSchema.nullish(),
  }),
  z.strictObject({
    type: z.literal("image"),
    detail: imageDetailSchema.nullish(),
    url: z.string(),
  }),
  z.strictObject({
    type: z.literal("localImage"),
    detail: imageDetailSchema.nullish(),
    path: z.string(),
  }),
  z.strictObject({ type: z.literal("audio"), fileId: z.string() }),
  z.strictObject({ type: z.literal("audio"), url: z.string() }),
  z.strictObject({ type: z.literal("localAudio"), path: z.string() }),
  z.strictObject({ type: z.literal("mention"), name: z.string(), path: z.string() }),
  z.strictObject({ type: z.literal("skill"), name: z.string(), path: z.string() }),
]);

const functionCallOutputContentItemSchema = z.union([
  z.strictObject({
    type: z.literal("input_image"),
    file_id: z.string(),
    detail: imageDetailSchema.optional(),
  }),
  z.strictObject({ type: z.literal("input_audio"), file_id: z.string() }),
  z.strictObject({ type: z.literal("input_text"), text: z.string() }),
  z.strictObject({
    type: z.literal("input_image"),
    image_url: z.string(),
    detail: imageDetailSchema.optional(),
  }),
  z.strictObject({ type: z.literal("input_audio"), audio_url: z.string() }),
  z.strictObject({ type: z.literal("encrypted_content"), encrypted_content: z.string() }),
]);

export const functionCallOutputBodySchema = z.union([
  z.string(),
  z.array(functionCallOutputContentItemSchema),
]);

const threadConfigurationFields = {
  model: nullableString,
  cwd: nullableString,
  approvalPolicy: codexAppServerApprovalPolicySchema.nullable().optional(),
  approvalsReviewer: codexAppServerApprovalsReviewerSchema.nullable().optional(),
  sandbox: sandboxModeSchema.nullable().optional(),
  config: codexAppServerJsonObjectSchema.nullable().optional(),
  developerInstructions: nullableString,
};

const turnEnvironmentSchema = z.strictObject({
  environmentId: z.string(),
  cwd: z.string(),
  runtimeWorkspaceRoots: z.array(z.string()).nullable().optional(),
});

const initialTurnsPageSchema = z.strictObject({
  limit: nullableUint32,
  sortDirection: sortDirectionSchema.nullable().optional(),
  itemsView: turnItemsViewSchema.nullable().optional(),
});

const additionalContextEntrySchema = z.strictObject({
  value: z.string(),
  kind: z.enum(["untrusted", "application"]),
});

export const codexAppServerRequestParamsSchemas = {
  initialize: z.strictObject({
    clientInfo: z.strictObject({
      name: z.string(),
      title: z.string().nullable(),
      version: z.string(),
    }),
    capabilities: z
      .strictObject({
        experimentalApi: z.boolean(),
        requestAttestation: z.boolean(),
        optOutNotificationMethods: z.array(z.string()).nullable().optional(),
      })
      .nullable(),
  }),
  "config/read": z.strictObject({
    includeLayers: z.boolean().optional(),
    cwd: nullableString,
  }),
  "configRequirements/read": z.undefined(),
  "experimentalFeature/list": z.strictObject({
    threadId: z.string(),
    cursor: nullableString,
  }),
  "model/list": z.strictObject({
    cursor: nullableString,
    limit: nullableUint32,
  }),
  "thread/fork": z.strictObject({
    threadId: z.string(),
    lastTurnId: nullableString,
    ...threadConfigurationFields,
    excludeTurns: z.boolean().optional(),
    deferGoalContinuation: z.boolean().optional(),
  }),
  "thread/list": z.strictObject({
    cursor: nullableString,
    limit: nullableUint32,
    sortKey: z
      .enum(["created_at", "updated_at", "recency_at", "section_position"])
      .nullable()
      .optional(),
    modelProviders: z.array(z.string()).nullable().optional(),
    sourceKinds: z
      .array(
        z.enum([
          "cli",
          "vscode",
          "exec",
          "appServer",
          "subAgent",
          "subAgentReview",
          "subAgentCompact",
          "subAgentThreadSpawn",
          "subAgentOther",
          "unknown",
        ]),
      )
      .nullable()
      .optional(),
    archived: nullableBoolean,
    cwd: z
      .union([z.string(), z.array(z.string())])
      .nullable()
      .optional(),
    useStateDbOnly: z.boolean().optional(),
  }),
  "thread/loaded/list": z.strictObject({ cursor: nullableString, limit: nullableUint32 }),
  "thread/read": z.strictObject({ threadId: z.string(), includeTurns: z.boolean().optional() }),
  "thread/resume": z.strictObject({
    threadId: z.string(),
    ...threadConfigurationFields,
    excludeTurns: z.boolean().optional(),
    initialTurnsPage: initialTurnsPageSchema.nullable().optional(),
  }),
  "thread/start": z.strictObject({
    ...threadConfigurationFields,
    ephemeral: nullableBoolean,
    historyMode: z.enum(["legacy", "paginated"]).nullable().optional(),
    environments: z.array(turnEnvironmentSchema).nullable().optional(),
  }),
  "thread/name/set": z.strictObject({ threadId: z.string(), name: z.string() }),
  "thread/compact/start": z.strictObject({ threadId: z.string() }),
  "thread/goal/set": z.strictObject({
    threadId: z.string(),
    origin: threadGoalMutationOriginSchema.nullable().optional(),
    objective: nullableString,
    status: codexAppServerThreadGoalStatusSchema.nullable().optional(),
  }),
  "thread/goal/clear": z.strictObject({
    threadId: z.string(),
    origin: threadGoalMutationOriginSchema.nullable().optional(),
  }),
  "thread/unsubscribe": z.strictObject({ threadId: z.string() }),
  /**
   * Holds the tool results and the command time limits of a thread while a user answers a request
   * that Codex does not know. Codex counts the holds. Experimental API.
   */
  "thread/increment_elicitation": z.strictObject({ threadId: z.string() }),
  "thread/decrement_elicitation": z.strictObject({ threadId: z.string() }),
  /** `event` is the snake_case core `GuardianAssessmentEvent` of the denied review. */
  "thread/approveGuardianDeniedAction": z.strictObject({ threadId: z.string(), event: z.json() }),
  /** Stops one background terminal of a thread. Experimental API since Codex 0.140.0. */
  "thread/backgroundTerminals/terminate": z.strictObject({
    threadId: z.string(),
    processId: z.string(),
  }),
  /** Stops every background terminal of a thread. Experimental API. */
  "thread/backgroundTerminals/clean": z.strictObject({ threadId: z.string() }),
  /** Lists the running background terminals of a thread, one page at a time. Experimental API. */
  "thread/backgroundTerminals/list": z.strictObject({
    threadId: z.string(),
    cursor: z.string().nullable().optional(),
  }),
  /** The settings of turns that Codex starts later, such as goal turns. */
  "thread/settings/update": z.strictObject({
    threadId: z.string(),
    model: nullableString,
    serviceTier: nullableString,
    effort: codexAppServerReasoningEffortSchema.nullable().optional(),
  }),
  /** Null asks for the usage of the signed-in account with the default read options. */
  "account/rateLimits/read": z.null(),
  "thread/turns/list": z.strictObject({
    threadId: z.string(),
    cursor: nullableString,
    limit: nullableUint32,
    sortDirection: sortDirectionSchema.nullable().optional(),
    itemsView: turnItemsViewSchema.nullable().optional(),
  }),
  /** Reads saved items of one turn. Codex leaves out each item that the turn does not have. */
  "thread/items/read": z.strictObject({
    threadId: z.string(),
    turnId: z.string(),
    itemIds: z.array(z.string()).min(1).max(100),
  }),
  "skills/list": z.strictObject({
    cwds: z.array(z.string()).optional(),
    forceReload: z.boolean().optional(),
  }),
  /** Without `threadId`, Codex lists only the servers of the user config. */
  "mcpServerStatus/list": z.strictObject({
    cursor: nullableString,
    limit: nullableUint32,
    detail: z.enum(["full", "toolsAndAuthOnly"]).nullable().optional(),
    threadId: nullableString,
  }),
  "mcpServer/oauth/login": z.strictObject({
    name: z.string(),
    threadId: nullableString,
    timeoutSecs: codexUint64Schema.nullable().optional(),
  }),
  /** One model response on an ephemeral fork of an idle root thread. Codex changes no history. */
  "thread/sample": z.strictObject({
    threadId: z.string(),
    /** The latest turn of the thread. It must be finished. */
    expectedTurnId: z.string(),
    prompt: z.string(),
    effort: codexAppServerReasoningEffortSchema.nullish(),
  }),
  "turn/settings/update": z.strictObject({
    threadId: z.string(),
    turnId: z.string(),
    model: nullableString,
    effort: codexAppServerReasoningEffortSchema.nullish(),
    serviceTier: nullableString,
  }),
  "turn/start": z.strictObject({
    threadId: z.string(),
    clientUserMessageId: nullableString,
    input: z.array(codexAppServerUserInputSchema),
    additionalContext: z.record(z.string(), additionalContextEntrySchema).nullable().optional(),
    approvalPolicy: codexAppServerApprovalPolicySchema.nullable().optional(),
    approvalsReviewer: codexAppServerApprovalsReviewerSchema.nullable().optional(),
    sandboxPolicy: codexAppServerSandboxPolicySchema.nullable().optional(),
    model: nullableString,
    serviceTier: nullableString,
    effort: codexAppServerReasoningEffortSchema.nullable().optional(),
    outputSchema: codexAppServerJsonValueSchema.nullable().optional(),
  }),
  "turn/steer": z.strictObject({
    threadId: z.string(),
    clientUserMessageId: nullableString,
    input: z.array(codexAppServerUserInputSchema),
    expectedTurnId: z.string(),
  }),
  "turn/interrupt": z.strictObject({ threadId: z.string(), turnId: z.string() }),
  fuzzyFileSearch: z.strictObject({
    query: z.string(),
    roots: z.array(z.string()),
    cancellationToken: z.string().nullable(),
  }),
};

export const codexAppServerClientRequestSchema = z.discriminatedUnion("method", [
  z.strictObject({
    method: z.literal("initialize"),
    params: codexAppServerRequestParamsSchemas.initialize,
  }),
  z.strictObject({
    method: z.literal("config/read"),
    params: codexAppServerRequestParamsSchemas["config/read"],
  }),
  z.strictObject({
    method: z.literal("configRequirements/read"),
    params: codexAppServerRequestParamsSchemas["configRequirements/read"],
  }),
  z.strictObject({
    method: z.literal("experimentalFeature/list"),
    params: codexAppServerRequestParamsSchemas["experimentalFeature/list"],
  }),
  z.strictObject({
    method: z.literal("model/list"),
    params: codexAppServerRequestParamsSchemas["model/list"],
  }),
  z.strictObject({
    method: z.literal("thread/fork"),
    params: codexAppServerRequestParamsSchemas["thread/fork"],
  }),
  z.strictObject({
    method: z.literal("thread/list"),
    params: codexAppServerRequestParamsSchemas["thread/list"],
  }),
  z.strictObject({
    method: z.literal("thread/loaded/list"),
    params: codexAppServerRequestParamsSchemas["thread/loaded/list"],
  }),
  z.strictObject({
    method: z.literal("thread/read"),
    params: codexAppServerRequestParamsSchemas["thread/read"],
  }),
  z.strictObject({
    method: z.literal("thread/resume"),
    params: codexAppServerRequestParamsSchemas["thread/resume"],
  }),
  z.strictObject({
    method: z.literal("thread/start"),
    params: codexAppServerRequestParamsSchemas["thread/start"],
  }),
  z.strictObject({
    method: z.literal("thread/name/set"),
    params: codexAppServerRequestParamsSchemas["thread/name/set"],
  }),
  z.strictObject({
    method: z.literal("thread/compact/start"),
    params: codexAppServerRequestParamsSchemas["thread/compact/start"],
  }),
  z.strictObject({
    method: z.literal("thread/goal/set"),
    params: codexAppServerRequestParamsSchemas["thread/goal/set"],
  }),
  z.strictObject({
    method: z.literal("thread/goal/clear"),
    params: codexAppServerRequestParamsSchemas["thread/goal/clear"],
  }),
  z.strictObject({
    method: z.literal("thread/unsubscribe"),
    params: codexAppServerRequestParamsSchemas["thread/unsubscribe"],
  }),
  z.strictObject({
    method: z.literal("thread/increment_elicitation"),
    params: codexAppServerRequestParamsSchemas["thread/increment_elicitation"],
  }),
  z.strictObject({
    method: z.literal("thread/decrement_elicitation"),
    params: codexAppServerRequestParamsSchemas["thread/decrement_elicitation"],
  }),
  z.strictObject({
    method: z.literal("thread/approveGuardianDeniedAction"),
    params: codexAppServerRequestParamsSchemas["thread/approveGuardianDeniedAction"],
  }),
  z.strictObject({
    method: z.literal("thread/backgroundTerminals/terminate"),
    params: codexAppServerRequestParamsSchemas["thread/backgroundTerminals/terminate"],
  }),
  z.strictObject({
    method: z.literal("thread/backgroundTerminals/clean"),
    params: codexAppServerRequestParamsSchemas["thread/backgroundTerminals/clean"],
  }),
  z.strictObject({
    method: z.literal("thread/backgroundTerminals/list"),
    params: codexAppServerRequestParamsSchemas["thread/backgroundTerminals/list"],
  }),
  z.strictObject({
    method: z.literal("thread/settings/update"),
    params: codexAppServerRequestParamsSchemas["thread/settings/update"],
  }),
  z.strictObject({
    method: z.literal("thread/turns/list"),
    params: codexAppServerRequestParamsSchemas["thread/turns/list"],
  }),
  z.strictObject({
    method: z.literal("thread/items/read"),
    params: codexAppServerRequestParamsSchemas["thread/items/read"],
  }),
  z.strictObject({
    method: z.literal("account/rateLimits/read"),
    params: codexAppServerRequestParamsSchemas["account/rateLimits/read"],
  }),
  z.strictObject({
    method: z.literal("skills/list"),
    params: codexAppServerRequestParamsSchemas["skills/list"],
  }),
  z.strictObject({
    method: z.literal("mcpServerStatus/list"),
    params: codexAppServerRequestParamsSchemas["mcpServerStatus/list"],
  }),
  z.strictObject({
    method: z.literal("mcpServer/oauth/login"),
    params: codexAppServerRequestParamsSchemas["mcpServer/oauth/login"],
  }),
  z.strictObject({
    method: z.literal("thread/sample"),
    params: codexAppServerRequestParamsSchemas["thread/sample"],
  }),
  z.strictObject({
    method: z.literal("turn/settings/update"),
    params: codexAppServerRequestParamsSchemas["turn/settings/update"],
  }),
  z.strictObject({
    method: z.literal("turn/start"),
    params: codexAppServerRequestParamsSchemas["turn/start"],
  }),
  z.strictObject({
    method: z.literal("turn/steer"),
    params: codexAppServerRequestParamsSchemas["turn/steer"],
  }),
  z.strictObject({
    method: z.literal("turn/interrupt"),
    params: codexAppServerRequestParamsSchemas["turn/interrupt"],
  }),
  z.strictObject({
    method: z.literal("fuzzyFileSearch"),
    params: codexAppServerRequestParamsSchemas.fuzzyFileSearch,
  }),
]);

export type CodexAppServerRequestParamsMap = {
  [Method in keyof typeof codexAppServerRequestParamsSchemas]: z.output<
    (typeof codexAppServerRequestParamsSchemas)[Method]
  >;
};
export type CodexAppServerSandboxMode = z.output<typeof sandboxModeSchema>;
export type CodexAppServerAskForApproval = z.output<typeof codexAppServerApprovalPolicySchema>;
export type CodexAppServerApprovalsReviewer = z.output<
  typeof codexAppServerApprovalsReviewerSchema
>;
export type CodexAppServerSandboxPolicy = z.output<typeof codexAppServerSandboxPolicySchema>;
export type CodexAppServerInitializeParams = CodexAppServerRequestParamsMap["initialize"];
export type CodexAppServerThreadStartParams = CodexAppServerRequestParamsMap["thread/start"];
export type CodexAppServerThreadResumeParams = CodexAppServerRequestParamsMap["thread/resume"];
export type CodexAppServerThreadForkParams = CodexAppServerRequestParamsMap["thread/fork"];
export type CodexAppServerThreadSetNameParams = CodexAppServerRequestParamsMap["thread/name/set"];
export type CodexAppServerThreadCompactStartParams =
  CodexAppServerRequestParamsMap["thread/compact/start"];
export type CodexAppServerThreadGoalSetParams = CodexAppServerRequestParamsMap["thread/goal/set"];
export type CodexAppServerThreadGoalClearParams =
  CodexAppServerRequestParamsMap["thread/goal/clear"];
export type CodexAppServerThreadUnsubscribeParams =
  CodexAppServerRequestParamsMap["thread/unsubscribe"];
export type CodexAppServerThreadBackgroundTerminalsTerminateParams =
  CodexAppServerRequestParamsMap["thread/backgroundTerminals/terminate"];
export type CodexAppServerThreadBackgroundTerminalsCleanParams =
  CodexAppServerRequestParamsMap["thread/backgroundTerminals/clean"];
export type CodexAppServerThreadBackgroundTerminalsListParams =
  CodexAppServerRequestParamsMap["thread/backgroundTerminals/list"];
export type CodexAppServerThreadSettingsUpdateParams =
  CodexAppServerRequestParamsMap["thread/settings/update"];
export type CodexAppServerThreadListParams = CodexAppServerRequestParamsMap["thread/list"];
export type CodexAppServerThreadLoadedListParams =
  CodexAppServerRequestParamsMap["thread/loaded/list"];
export type CodexAppServerThreadReadParams = CodexAppServerRequestParamsMap["thread/read"];
export type CodexAppServerThreadTurnsListParams =
  CodexAppServerRequestParamsMap["thread/turns/list"];
export type CodexAppServerThreadItemsReadParams =
  CodexAppServerRequestParamsMap["thread/items/read"];
export type CodexAppServerSkillsListParams = CodexAppServerRequestParamsMap["skills/list"];
export type CodexAppServerMcpServerStatusListParams =
  CodexAppServerRequestParamsMap["mcpServerStatus/list"];
export type CodexAppServerMcpServerOauthLoginParams =
  CodexAppServerRequestParamsMap["mcpServer/oauth/login"];
export type CodexAppServerTurnStartParams = CodexAppServerRequestParamsMap["turn/start"];
export type CodexAppServerUserInput = z.output<typeof codexAppServerUserInputSchema>;
export type CodexAppServerTurnSteerParams = CodexAppServerRequestParamsMap["turn/steer"];
export type CodexAppServerTurnInterruptParams = CodexAppServerRequestParamsMap["turn/interrupt"];
export type CodexAppServerConfigReadParams = CodexAppServerRequestParamsMap["config/read"];
export type CodexAppServerFuzzyFileSearchParams = CodexAppServerRequestParamsMap["fuzzyFileSearch"];
type CodexAppServerClientRequestSchemaMap = typeof codexAppServerRequestParamsSchemas;
type CodexAppServerParsedClientRequestMap = {
  [Method in keyof CodexAppServerClientRequestSchemaMap]: {
    method: Method;
    params: z.output<CodexAppServerClientRequestSchemaMap[Method]>;
  };
};
type CodexAppServerClientRequestCandidate = {
  method: keyof CodexAppServerClientRequestSchemaMap;
  params: CodexAppServerRequestParamsMap[keyof CodexAppServerRequestParamsMap];
};
export type CodexAppServerParsedClientRequest = z.output<typeof codexAppServerClientRequestSchema>;

export function parseCodexAppServerClientRequest<
  Method extends keyof CodexAppServerClientRequestSchemaMap,
>(value: {
  method: Method;
  params: CodexAppServerRequestParamsMap[Method];
}): CodexAppServerParsedClientRequestMap[Method];
export function parseCodexAppServerClientRequest(
  value: CodexAppServerClientRequestCandidate,
): CodexAppServerParsedClientRequest;
export function parseCodexAppServerClientRequest(
  value: JSONType,
): CodexAppServerParsedClientRequest;
export function parseCodexAppServerClientRequest(
  value: JSONType | CodexAppServerClientRequestCandidate,
): CodexAppServerParsedClientRequest {
  return codexAppServerClientRequestSchema.parse(value);
}
