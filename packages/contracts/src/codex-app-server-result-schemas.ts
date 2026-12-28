import { z } from "zod";
import {
  codexAppServerMcpServerOauthLoginResponseSchema,
  codexAppServerMcpServerStatusListResponseSchema,
  codexAppServerModelListResponseSchema,
  codexAppServerSkillsListResponseSchema,
  type CodexAppServerMcpServerOauthLoginResponse,
  type CodexAppServerMcpServerStatusListResponse,
  type CodexAppServerModelListResponse,
  type CodexAppServerSkillsListResponse,
} from "./codex-app-server-catalog-schemas";
import { codexUint32Schema } from "./codex-app-server-number-schemas";
import {
  codexAppServerAccountRateLimitsResponseSchema,
  type CodexAppServerAccountRateLimitsResponse,
} from "./codex-app-server-account-schemas";
import {
  codexAppServerApprovalPolicySchema,
  codexAppServerApprovalsReviewerSchema,
  codexAppServerMultiAgentModeSchema,
  codexAppServerReasoningEffortSchema,
  codexAppServerSandboxPolicySchema,
} from "./codex-app-server-request-schemas";
import {
  codexAppServerThreadGoalSchema,
  codexAppServerThreadSchema,
  codexAppServerThreadItemSchema,
  codexAppServerTurnSchema,
} from "./codex-app-server-thread-schemas";
import type { JSONType } from "zod";

const codexAppServerActivePermissionProfileSchema = z.object({
  id: z.string(),
  extends: z.string().nullable(),
});
export type CodexAppServerActivePermissionProfile = z.output<
  typeof codexAppServerActivePermissionProfileSchema
>;

const codexAppServerTurnsPageSchema = z.object({
  data: z.array(codexAppServerTurnSchema),
  nextCursor: z.string().nullable(),
  backwardsCursor: z.string().nullable(),
});
export type CodexAppServerTurnsPage = z.output<typeof codexAppServerTurnsPageSchema>;

const codexAppServerThreadLaunchResultSchema = z.object({
  approvalPolicy: codexAppServerApprovalPolicySchema,
  approvalsReviewer: codexAppServerApprovalsReviewerSchema,
  activePermissionProfile: codexAppServerActivePermissionProfileSchema.nullable(),
  cwd: z.string(),
  instructionSources: z.array(z.string()),
  model: z.string(),
  modelProvider: z.string(),
  multiAgentMode: codexAppServerMultiAgentModeSchema,
  reasoningEffort: codexAppServerReasoningEffortSchema.nullable(),
  runtimeWorkspaceRoots: z.array(z.string()),
  sandbox: codexAppServerSandboxPolicySchema,
  serviceTier: z.string().nullable(),
  thread: codexAppServerThreadSchema,
});

const codexAppServerThreadResumeResultSchema = codexAppServerThreadLaunchResultSchema.extend({
  initialTurnsPage: codexAppServerTurnsPageSchema.nullable().optional(),
  turnsBackwardsCursor: z.string().nullable().optional(),
  itemsBackwardsCursor: z.string().nullable().optional(),
});

/**
 * The effective configuration of a folder. OpenDucktor reads only the configured MCP servers, so
 * it can turn each one off for a thread.
 */
const codexAppServerConfigReadResponseSchema = z.object({
  config: z.object({
    mcp_servers: z.record(z.string(), z.unknown()).nullable().optional(),
    model_provider: z.string().nullable().optional(),
    model_context_window: z.number().int().positive().nullable().optional(),
    model_auto_compact_token_limit: z.number().int().positive().nullable().optional(),
  }),
  /** The configuration layers, with `includeLayers`. `name.type` names the source of a layer. */
  layers: z
    .array(
      z.object({
        name: z.object({ type: z.string() }),
        config: z.unknown(),
        disabledReason: z.string().nullable().optional(),
      }),
    )
    .nullable()
    .optional(),
});
export type CodexAppServerConfigReadResponse = z.output<
  typeof codexAppServerConfigReadResponseSchema
>;

/**
 * The managed requirements. OpenDucktor reads the features that the policy pins, whether only
 * managed hooks may run, and the models whose approvals Codex always sends to automatic review.
 * An older Codex does not send `autoReview`.
 */
const codexAppServerConfigRequirementsReadResponseSchema = z.object({
  requirements: z
    .object({
      featureRequirements: z.record(z.string(), z.boolean()).nullable().optional(),
      allowManagedHooksOnly: z.boolean().nullable().optional(),
      autoReview: z
        .object({ requiredOnModels: z.array(z.string()).nullable().optional() })
        .nullable()
        .optional(),
    })
    .nullable(),
});
export type CodexAppServerConfigRequirementsReadResponse = z.output<
  typeof codexAppServerConfigRequirementsReadResponseSchema
>;

const codexAppServerInitializeResponseSchema = z.object({
  codexHome: z.string(),
  platformFamily: z.string(),
  platformOs: z.string(),
  userAgent: z.string(),
});
const codexAppServerThreadListResponseSchema = z.object({
  backwardsCursor: z.string().nullable(),
  data: z.array(codexAppServerThreadSchema),
  nextCursor: z.string().nullable(),
});
const codexAppServerThreadLoadedListResponseSchema = z.object({
  data: z.array(z.string()),
  nextCursor: z.string().nullable(),
});
const codexAppServerThreadReadResponseSchema = z.object({ thread: codexAppServerThreadSchema });
const codexAppServerEmptyResponseSchema = z.object({});
const codexAppServerThreadTurnsListResponseSchema = z.object({
  backwardsCursor: z.string().nullable(),
  data: z.array(codexAppServerTurnSchema),
  nextCursor: z.string().nullable(),
});
const codexAppServerThreadItemsReadResponseSchema = z.object({
  data: z.array(z.object({ turnId: z.string(), item: codexAppServerThreadItemSchema })),
});
const codexAppServerTurnStartResultSchema = z.object({ turn: codexAppServerTurnSchema });
const codexAppServerTurnSteerResultSchema = z.object({ turnId: z.string() });
const codexAppServerGitDiffToRemoteResponseSchema = z.object({
  diff: z.string(),
  sha: z.string(),
});
const codexAppServerFuzzyFileSearchResponseSchema = z.object({
  files: z.array(
    z.object({
      root: z.string(),
      path: z.string(),
      match_type: z.enum(["file", "directory"]),
      file_name: z.string(),
      score: codexUint32Schema,
      indices: z.array(codexUint32Schema).nullable(),
    }),
  ),
});

export type CodexAppServerInitializeResponse = z.output<
  typeof codexAppServerInitializeResponseSchema
>;
export type CodexAppServerThreadStartResult = z.output<
  typeof codexAppServerThreadLaunchResultSchema
>;
export type CodexAppServerThreadResumeResult = z.output<
  typeof codexAppServerThreadResumeResultSchema
>;
export type CodexAppServerThreadForkResult = CodexAppServerThreadStartResult;
export type CodexAppServerThreadSetNameResult = z.output<typeof codexAppServerEmptyResponseSchema>;
export type CodexAppServerThreadCompactStartResult = CodexAppServerThreadSetNameResult;
const codexAppServerThreadGoalSetResultSchema = z.object({ goal: codexAppServerThreadGoalSchema });
export type CodexAppServerThreadGoalSetResult = z.output<
  typeof codexAppServerThreadGoalSetResultSchema
>;
const codexAppServerThreadGoalClearResultSchema = z.object({ cleared: z.boolean() });
const codexAppServerThreadUnsubscribeResultSchema = z.object({ status: z.string() });
export type CodexAppServerThreadUnsubscribeResult = z.output<
  typeof codexAppServerThreadUnsubscribeResultSchema
>;
const codexAppServerThreadBackgroundTerminalsTerminateResultSchema = z.object({
  terminated: z.boolean(),
});
export type CodexAppServerThreadBackgroundTerminalsTerminateResult = z.output<
  typeof codexAppServerThreadBackgroundTerminalsTerminateResultSchema
>;
const codexAppServerThreadBackgroundTerminalsListResultSchema = z.object({
  data: z.array(z.object({ itemId: z.string(), processId: z.string(), command: z.string() })),
  nextCursor: z.string().nullable(),
});
export type CodexAppServerThreadBackgroundTerminalsListResult = z.output<
  typeof codexAppServerThreadBackgroundTerminalsListResultSchema
>;
export type CodexAppServerThreadGoalClearResult = z.output<
  typeof codexAppServerThreadGoalClearResultSchema
>;
export type CodexAppServerThreadListResponse = z.output<
  typeof codexAppServerThreadListResponseSchema
>;
export type CodexAppServerThreadLoadedListResponse = z.output<
  typeof codexAppServerThreadLoadedListResponseSchema
>;
export type CodexAppServerThreadReadResponse = z.output<
  typeof codexAppServerThreadReadResponseSchema
>;
export type CodexAppServerThreadTurnsListResponse = z.output<
  typeof codexAppServerThreadTurnsListResponseSchema
>;
export type CodexAppServerThreadItemsReadResponse = z.output<
  typeof codexAppServerThreadItemsReadResponseSchema
>;
export type CodexAppServerTurnStartResult = z.output<typeof codexAppServerTurnStartResultSchema>;
export type CodexAppServerTurnSteerResult = z.output<typeof codexAppServerTurnSteerResultSchema>;
export type CodexAppServerTurnInterruptResult = CodexAppServerThreadSetNameResult;
export type CodexAppServerGitDiffToRemoteResponse = z.output<
  typeof codexAppServerGitDiffToRemoteResponseSchema
>;
export type CodexAppServerFuzzyFileSearchResponse = z.output<
  typeof codexAppServerFuzzyFileSearchResponseSchema
>;
export type CodexAppServerFuzzyFileSearchResult =
  CodexAppServerFuzzyFileSearchResponse["files"][number];
export type CodexAppServerFuzzyFileSearchMatchType =
  CodexAppServerFuzzyFileSearchResult["match_type"];

export type CodexAppServerRequestResultMap = {
  initialize: CodexAppServerInitializeResponse;
  "config/read": CodexAppServerConfigReadResponse;
  "configRequirements/read": CodexAppServerConfigRequirementsReadResponse;
  "experimentalFeature/list": {
    data: { name: string; enabled: boolean }[];
    nextCursor: string | null;
  };
  "model/list": CodexAppServerModelListResponse;
  "thread/fork": CodexAppServerThreadForkResult;
  "thread/list": CodexAppServerThreadListResponse;
  "thread/loaded/list": CodexAppServerThreadLoadedListResponse;
  "thread/read": CodexAppServerThreadReadResponse;
  "thread/resume": CodexAppServerThreadResumeResult;
  "thread/start": CodexAppServerThreadStartResult;
  "thread/name/set": CodexAppServerThreadSetNameResult;
  "thread/compact/start": CodexAppServerThreadCompactStartResult;
  "thread/goal/set": CodexAppServerThreadGoalSetResult;
  "thread/goal/clear": CodexAppServerThreadGoalClearResult;
  "thread/settings/update": CodexAppServerThreadSetNameResult;
  "thread/unsubscribe": CodexAppServerThreadUnsubscribeResult;
  "thread/approveGuardianDeniedAction": CodexAppServerThreadSetNameResult;
  "thread/backgroundTerminals/terminate": CodexAppServerThreadBackgroundTerminalsTerminateResult;
  "thread/backgroundTerminals/clean": CodexAppServerThreadSetNameResult;
  "thread/backgroundTerminals/list": CodexAppServerThreadBackgroundTerminalsListResult;
  "thread/turns/list": CodexAppServerThreadTurnsListResponse;
  "thread/items/read": CodexAppServerThreadItemsReadResponse;
  "account/rateLimits/read": CodexAppServerAccountRateLimitsResponse;
  "skills/list": CodexAppServerSkillsListResponse;
  "mcpServerStatus/list": CodexAppServerMcpServerStatusListResponse;
  "mcpServer/oauth/login": CodexAppServerMcpServerOauthLoginResponse;
  /** Null when the response attempted a tool call or had no text. */
  "thread/sample": { text: string | null };
  "turn/settings/update": { status: "applied" | "targetUnavailable" };
  "turn/start": CodexAppServerTurnStartResult;
  "turn/steer": CodexAppServerTurnSteerResult;
  "turn/interrupt": CodexAppServerTurnInterruptResult;
  gitDiffToRemote: CodexAppServerGitDiffToRemoteResponse;
  fuzzyFileSearch: CodexAppServerFuzzyFileSearchResponse;
};

type CodexAppServerRequestResultSchemaMap = {
  [Method in keyof CodexAppServerRequestResultMap]: z.ZodType<
    CodexAppServerRequestResultMap[Method]
  >;
};

const codexAppServerRequestResultSchemas: CodexAppServerRequestResultSchemaMap = {
  initialize: codexAppServerInitializeResponseSchema,
  "config/read": codexAppServerConfigReadResponseSchema,
  "configRequirements/read": codexAppServerConfigRequirementsReadResponseSchema,
  "experimentalFeature/list": z.object({
    data: z.array(z.object({ name: z.string(), enabled: z.boolean() })),
    nextCursor: z.string().nullable(),
  }),
  "model/list": codexAppServerModelListResponseSchema,
  "thread/fork": codexAppServerThreadLaunchResultSchema,
  "thread/list": codexAppServerThreadListResponseSchema,
  "thread/loaded/list": codexAppServerThreadLoadedListResponseSchema,
  "thread/read": codexAppServerThreadReadResponseSchema,
  "thread/resume": codexAppServerThreadResumeResultSchema,
  "thread/start": codexAppServerThreadLaunchResultSchema,
  "thread/name/set": codexAppServerEmptyResponseSchema,
  "thread/compact/start": codexAppServerEmptyResponseSchema,
  "thread/goal/set": codexAppServerThreadGoalSetResultSchema,
  "thread/goal/clear": codexAppServerThreadGoalClearResultSchema,
  "thread/settings/update": codexAppServerEmptyResponseSchema,
  "thread/unsubscribe": codexAppServerThreadUnsubscribeResultSchema,
  "thread/approveGuardianDeniedAction": codexAppServerEmptyResponseSchema,
  "thread/backgroundTerminals/terminate":
    codexAppServerThreadBackgroundTerminalsTerminateResultSchema,
  "thread/backgroundTerminals/clean": codexAppServerEmptyResponseSchema,
  "thread/backgroundTerminals/list": codexAppServerThreadBackgroundTerminalsListResultSchema,
  "thread/turns/list": codexAppServerThreadTurnsListResponseSchema,
  "thread/items/read": codexAppServerThreadItemsReadResponseSchema,
  "account/rateLimits/read": codexAppServerAccountRateLimitsResponseSchema,
  "skills/list": codexAppServerSkillsListResponseSchema,
  "mcpServerStatus/list": codexAppServerMcpServerStatusListResponseSchema,
  "mcpServer/oauth/login": codexAppServerMcpServerOauthLoginResponseSchema,
  "thread/sample": z.object({ text: z.string().nullable() }),
  "turn/settings/update": z.object({ status: z.enum(["applied", "targetUnavailable"]) }),
  "turn/start": codexAppServerTurnStartResultSchema,
  "turn/steer": codexAppServerTurnSteerResultSchema,
  "turn/interrupt": codexAppServerEmptyResponseSchema,
  gitDiffToRemote: codexAppServerGitDiffToRemoteResponseSchema,
  fuzzyFileSearch: codexAppServerFuzzyFileSearchResponseSchema,
};

export const codexAppServerRequestResultSchemaFor = <
  Method extends keyof CodexAppServerRequestResultSchemaMap,
>(
  method: Method,
): CodexAppServerRequestResultSchemaMap[Method] => codexAppServerRequestResultSchemas[method];

export const parseCodexAppServerRequestResult = <
  Method extends keyof CodexAppServerRequestResultSchemaMap,
>(
  method: Method,
  value: JSONType | CodexAppServerRequestResultMap[keyof CodexAppServerRequestResultMap],
): CodexAppServerRequestResultMap[Method] =>
  codexAppServerRequestResultSchemaFor(method).parse(value);
