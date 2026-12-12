import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";
import type { SchemaCommandContract } from "./schema-command-contract";
import { type RuntimeKind, runtimeKindSchema } from "./agent-runtime-schemas";
import { workspaceRefSchema } from "./workspace-id-schemas";

export const agentAssetKindValues = ["skill", "subagent", "mcp_server"] as const;
const agentAssetKindSchema = z.enum(agentAssetKindValues);
export type AgentAssetKind = z.infer<typeof agentAssetKindSchema>;

const agentAssetLevelValues = ["user", "repository"] as const;
const agentAssetLevelSchema = z.enum(agentAssetLevelValues);
export type AgentAssetLevel = z.infer<typeof agentAssetLevelSchema>;

/**
 * `user`, `repository`, and `local` definitions are editable. `plugin`, `bundled`, `managed`, and
 * `other` definitions are read-only and can have a native toggle. A `cloud_connector` is listed only.
 */
const agentAssetSourceValues = [
  "user",
  "repository",
  "local",
  "plugin",
  "bundled",
  "managed",
  "other",
  "cloud_connector",
] as const;
const agentAssetSourceSchema = z.enum(agentAssetSourceValues);
export type AgentAssetSource = z.infer<typeof agentAssetSourceSchema>;

/** The runtimes that have agent assets, in the order that the client shows and the host writes. */
export const AGENT_ASSET_RUNTIME_KINDS: readonly RuntimeKind[] = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
];

export const RESERVED_AGENT_ASSET_MCP_NAME = "openducktor";

/** `null` reads only user-level assets. */
/** The native runtime config of one runner, for all workspaces or for the checkout of one. */
const agentAssetScopeSchema = z.strictObject({
  runnerId: runnerIdSchema,
  workspace: workspaceRefSchema.nullable(),
});
export type AgentAssetScope = z.infer<typeof agentAssetScopeSchema>;

const agentAssetDefinitionKeySchema = z.strictObject({
  runtimeKind: runtimeKindSchema,
  id: z.string().min(1),
});
export type AgentAssetDefinitionKey = z.infer<typeof agentAssetDefinitionKeySchema>;

const agentAssetDefinitionRefSchema = agentAssetDefinitionKeySchema.extend({
  revision: z.string().min(1),
});
export type AgentAssetDefinitionRef = z.infer<typeof agentAssetDefinitionRefSchema>;

const agentAssetNativeFormatSchema = z.enum(["yaml", "toml", "json"]);
export type AgentAssetNativeFormat = z.infer<typeof agentAssetNativeFormatSchema>;

/** The value of one runtime option: a text, a number, a boolean, or a list of texts. */
const agentAssetOptionValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
]);
export type AgentAssetOptionValue = z.infer<typeof agentAssetOptionValueSchema>;

/** The runtime options that a copy sets, by key. A key that is absent is not set. */
const agentAssetOptionsSchema = z.record(z.string().min(1), agentAssetOptionValueSchema);
export type AgentAssetOptions = z.infer<typeof agentAssetOptionsSchema>;

/**
 * The fields of one native copy that the common fields do not cover. `options` holds the known
 * runtime options with a simple value. `text` holds the other fields, in the runtime's format.
 */
const agentAssetNativeTextSchema = z.strictObject({
  format: agentAssetNativeFormatSchema,
  text: z.string(),
  options: agentAssetOptionsSchema,
});
export type AgentAssetNativeText = z.infer<typeof agentAssetNativeTextSchema>;

/** A secret value stays on the host. The client gets only its key. */
const agentAssetMaskedSecretSchema = z.strictObject({ key: z.string().min(1) });

const agentAssetMcpTransportSchema = z.enum(["stdio", "remote"]);
export type AgentAssetMcpTransport = z.infer<typeof agentAssetMcpTransportSchema>;

/**
 * Who can start a skill. `user_only` keeps the agent from loading it on its own; the user still
 * runs it by name. `agent_only` hides it from the slash menu of the user.
 */
export const agentAssetSkillInvocationValues = [
  "agent_and_user",
  "user_only",
  "agent_only",
] as const;
const agentAssetSkillInvocationSchema = z.enum(agentAssetSkillInvocationValues);
export type AgentAssetSkillInvocation = z.infer<typeof agentAssetSkillInvocationSchema>;

/**
 * The model of a subagent copy in the IDs of its runtime, such as `gpt-5.5` with effort `high`.
 * `null` keeps the value of the main session.
 */
const agentAssetModelChoiceSchema = z.strictObject({
  model: z.string().min(1).nullable(),
  effort: z.string().min(1).nullable(),
});
export type AgentAssetModelChoice = z.infer<typeof agentAssetModelChoiceSchema>;

const agentAssetContentSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("skill"),
    instructions: z.string(),
    invocation: agentAssetSkillInvocationSchema,
    native: agentAssetNativeTextSchema,
  }),
  z.strictObject({
    kind: z.literal("subagent"),
    instructions: z.string(),
    model: agentAssetModelChoiceSchema,
    native: agentAssetNativeTextSchema,
  }),
  z.strictObject({
    kind: z.literal("mcp_server"),
    transport: agentAssetMcpTransportSchema,
    command: z.string(),
    args: z.array(z.string()),
    env: z.array(agentAssetMaskedSecretSchema),
    url: z.string(),
    headers: z.array(agentAssetMaskedSecretSchema),
    native: agentAssetNativeTextSchema,
  }),
]);
export type AgentAssetContent = z.infer<typeof agentAssetContentSchema>;

const agentAssetActionsSchema = z.strictObject({
  edit: z.boolean(),
  delete: z.boolean(),
  toggle: z.boolean(),
  /** Why the definition has no toggle, or which other setting decides its state. */
  toggleReason: z.string().nullable(),
});
export type AgentAssetActions = z.infer<typeof agentAssetActionsSchema>;

const agentAssetDefinitionSchema = z.strictObject({
  /** Equal in every runtime list that reads the same entry. */
  id: z.string().min(1),
  kind: agentAssetKindSchema,
  name: z.string().min(1),
  description: z.string().nullable(),
  level: agentAssetLevelSchema.nullable(),
  source: agentAssetSourceSchema,
  sourceLabel: z.string().nullable(),
  path: z.string().nullable(),
  readers: z.array(runtimeKindSchema).min(1),
  gitTracked: z.boolean(),
  /** This is the definition that the runtime uses for the name. */
  active: z.boolean(),
  enabled: z.boolean(),
  stateReason: z.string().nullable(),
  actions: agentAssetActionsSchema,
  /** Revision of this entry only. */
  revision: z.string().min(1),
  /** `null` for read-only sources. */
  content: agentAssetContentSchema.nullable(),
});
export type AgentAssetDefinition = z.infer<typeof agentAssetDefinitionSchema>;

export const agentAssetNativeFieldTypeValues = [
  "string",
  "boolean",
  "number",
  "string_list",
  "enum",
  "object",
] as const;

/**
 * One field that a runtime reads in the native text of a definition, outside the common fields.
 * The editor offers it for completion. `example` is a whole line, or lines, in the native format.
 */
/** The token of a creatable path template that stands for the name of the definition. */
export const AGENT_ASSET_PATH_NAME_TOKEN = "{name}";

export const agentAssetFormFieldValues = [
  "name",
  "description",
  "instructions",
  "invocation",
  "model",
  "connection",
  "switch",
  "kept",
] as const;
export type AgentAssetFormField = (typeof agentAssetFormFieldValues)[number];

const agentAssetNativeFieldSchema = z.strictObject({
  key: z.string().min(1),
  type: z.enum(agentAssetNativeFieldTypeValues),
  /** The values that the runtime accepts, for an enum. Empty for another type. */
  values: z.array(z.string().min(1)),
  description: z.string().min(1),
  example: z.string().min(1),
  deprecated: z.boolean(),
  /** The label of the editor, when the words of the key do not read well. */
  label: z.string().min(1).optional(),
  /** The value that the runtime uses when the field is not set, in the unit of the field. */
  default: z.string().min(1).optional(),
  /** The unit of a number field. */
  unit: z.enum(["ms", "s"]).optional(),
  /**
   * The part of OpenDucktor that writes this field: a form field, the on/off switch, or `kept` for
   * a field that a save keeps as it is. A field without it is an option.
   */
  setBy: z.enum(agentAssetFormFieldValues).optional(),
  /** The only MCP transport whose entries the runtime reads this field in. */
  transport: agentAssetMcpTransportSchema.optional(),
  /** The file next to the definition that holds this field, such as `agents/openai.yaml`. */
  file: z.string().min(1).optional(),
  /** The value that OpenDucktor writes in a new file when the form does not set the field. */
  newFileValue: z.string().min(1).optional(),
  /** The option has an effect only while another option of the file has this value. */
  requires: z.strictObject({ key: z.string().min(1), value: z.string().min(1) }).optional(),
  /** The editor offers the models of the runtime for this field. */
  models: z.literal(true).optional(),
});
export type AgentAssetNativeField = z.infer<typeof agentAssetNativeFieldSchema>;

const agentAssetNativeFieldsSchema = z.strictObject({
  skill: z.array(agentAssetNativeFieldSchema),
  subagent: z.array(agentAssetNativeFieldSchema),
  mcp_server: z.array(agentAssetNativeFieldSchema),
});
export type AgentAssetNativeFields = z.infer<typeof agentAssetNativeFieldsSchema>;

const runtimeAgentAssetsSchema = z.strictObject({
  runtimeKind: runtimeKindSchema,
  definitions: z.array(agentAssetDefinitionSchema),
  /** The native fields of each kind that this runtime reads, for the editor. */
  nativeFields: agentAssetNativeFieldsSchema,
  /** Every location where the runtime can create a definition, in its order of preference. */
  creatable: z.array(
    z.strictObject({
      kind: agentAssetKindSchema,
      level: agentAssetLevelSchema,
      location: z.string().min(1),
      /**
       * Every runtime that reads the location. A save gives a runtime of this list the file of
       * the location, so the runtimes share one file.
       */
      readers: z.array(runtimeKindSchema).min(1),
      nativeFormat: agentAssetNativeFormatSchema,
      /** The path of a new file, with `{name}` in place of the name of the definition. */
      pathTemplate: z.string().min(1),
    }),
  ),
});
export type RuntimeAgentAssets = z.infer<typeof runtimeAgentAssetsSchema>;

export const agentAssetMcpConnectionStateSchema = z.enum([
  "connecting",
  "connected",
  "failed",
  "needs_sign_in",
  /** The runtime starts the server only when an agent session uses it. */
  "not_started",
  "disabled",
]);
export type AgentAssetMcpConnectionState = z.infer<typeof agentAssetMcpConnectionStateSchema>;

const agentAssetMcpSignInSchema = z.discriminatedUnion("via", [
  z.strictObject({ via: z.literal("runtime") }),
  z.strictObject({ via: z.literal("cli"), instructions: z.string().min(1) }),
]);
export type AgentAssetMcpSignIn = z.infer<typeof agentAssetMcpSignInSchema>;

const runtimeMcpConnectionsSchema = z.strictObject({
  runtimeKind: runtimeKindSchema,
  servers: z.array(
    z.strictObject({
      name: z.string().min(1),
      state: agentAssetMcpConnectionStateSchema,
      error: z.string().nullable(),
      signIn: agentAssetMcpSignInSchema.nullable(),
    }),
  ),
});
export type RuntimeMcpConnections = z.infer<typeof runtimeMcpConnectionsSchema>;
export type RuntimeMcpConnection = RuntimeMcpConnections["servers"][number];

const agentAssetRuntimeInputSchema = agentAssetScopeSchema.extend({
  runtimeKind: runtimeKindSchema,
});
export type AgentAssetRuntimeInput = z.infer<typeof agentAssetRuntimeInputSchema>;

const agentAssetMcpConnectionsInputSchema = agentAssetRuntimeInputSchema.extend({
  workingDirectory: z.string().min(1).optional(),
});
export type AgentAssetMcpConnectionsInput = z.infer<typeof agentAssetMcpConnectionsInputSchema>;

const agentAssetSecretInputSchema = z.strictObject({
  key: z.string().trim(),
  value: z.union([
    /** The saved value of `key` in the copy that the save edits. */
    z.strictObject({ keep: z.literal(true) }),
    z.strictObject({ set: z.string() }),
  ]),
});
export type AgentAssetSecretInput = z.infer<typeof agentAssetSecretInputSchema>;

const assetNameSchema = z.string().trim().min(1).max(128);

const agentAssetDraftSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("skill"),
    name: assetNameSchema,
    description: z.string(),
    instructions: z.string(),
    invocation: agentAssetSkillInvocationSchema,
  }),
  z.strictObject({
    kind: z.literal("subagent"),
    name: assetNameSchema,
    description: z.string(),
    instructions: z.string(),
  }),
  z.strictObject({
    kind: z.literal("mcp_server"),
    name: assetNameSchema,
    transport: agentAssetMcpTransportSchema,
    command: z.string(),
    args: z.array(z.string()),
    env: z.array(agentAssetSecretInputSchema),
    url: z.string(),
    headers: z.array(agentAssetSecretInputSchema),
  }),
]);
export type AgentAssetDraft = z.infer<typeof agentAssetDraftSchema>;

/** One file that a save writes, for every runtime that reads it. */
const agentAssetSaveFileSchema = z.strictObject({
  /** The runtimes that the save gives this file. Each runtime is in one file of the save. */
  runtimes: z.array(runtimeKindSchema).min(1),
  /** The copy that the save updates, or the `location` of a creatable store for a new file. */
  target: z.union([
    z.strictObject({ update: agentAssetDefinitionRefSchema }),
    z.strictObject({ location: z.string().min(1) }),
  ]),
  nativeText: z.string(),
  /** The runtime options of the file. A known option that is absent is removed. */
  options: agentAssetOptionsSchema,
  /** The model of a subagent file. `null` for a skill or an MCP server. */
  model: agentAssetModelChoiceSchema.nullable(),
});
export type AgentAssetSaveFile = z.infer<typeof agentAssetSaveFileSchema>;

const agentAssetSaveInputSchema = agentAssetScopeSchema.extend({
  level: agentAssetLevelSchema,
  draft: agentAssetDraftSchema,
  files: z.array(agentAssetSaveFileSchema).min(1),
  /**
   * The copy that a new copy comes from, as when the user adds an asset to another runtime. The new
   * copy gets its kept secret values and, for a skill, the other files of its folder. An updated
   * copy keeps its own values.
   */
  sourceCopy: agentAssetDefinitionKeySchema.optional(),
});
export type AgentAssetSaveInput = z.infer<typeof agentAssetSaveInputSchema>;

const agentAssetFieldSchema = z.enum([
  "name",
  "description",
  "instructions",
  "transport",
  "command",
  "args",
  "env",
  "url",
  "headers",
  "invocation",
  "model",
  "nativeText",
  "runtimes",
]);
export type AgentAssetField = z.infer<typeof agentAssetFieldSchema>;

const agentAssetIssueSchema = z.strictObject({
  runtimeKind: runtimeKindSchema.nullable(),
  field: agentAssetFieldSchema,
  message: z.string().min(1),
});
export type AgentAssetIssue = z.infer<typeof agentAssetIssueSchema>;

const agentAssetSaveResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("rejected"), issues: z.array(agentAssetIssueSchema) }),
  z.strictObject({
    status: z.literal("applied"),
    results: z.array(
      z.discriminatedUnion("outcome", [
        z.strictObject({
          outcome: z.literal("saved"),
          runtimeKinds: z.array(runtimeKindSchema).min(1),
          path: z.string(),
        }),
        z.strictObject({
          outcome: z.literal("failed"),
          runtimeKinds: z.array(runtimeKindSchema).min(1),
          path: z.string(),
          message: z.string().min(1),
        }),
      ]),
    ),
  }),
]);
export type AgentAssetSaveResult = z.infer<typeof agentAssetSaveResultSchema>;

const agentAssetDeleteInputSchema = agentAssetScopeSchema.extend({
  definition: agentAssetDefinitionRefSchema,
});
export type AgentAssetDeleteInput = z.infer<typeof agentAssetDeleteInputSchema>;

const agentAssetDeleteResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("deleted") }),
  z.strictObject({ status: z.literal("conflict"), message: z.string().min(1) }),
]);
export type AgentAssetDeleteResult = z.infer<typeof agentAssetDeleteResultSchema>;

const agentAssetSetEnabledInputSchema = agentAssetScopeSchema.extend({
  definition: agentAssetDefinitionKeySchema,
  enabled: z.boolean(),
});
export type AgentAssetSetEnabledInput = z.infer<typeof agentAssetSetEnabledInputSchema>;

const agentAssetMcpSignInInputSchema = agentAssetRuntimeInputSchema.extend({
  serverName: z.string().min(1),
});
export type AgentAssetMcpSignInInput = z.infer<typeof agentAssetMcpSignInInputSchema>;

const agentAssetMcpSignInStartSchema = z.strictObject({
  attemptId: z.string().min(1),
  authorizationUrl: z.url(),
});
export type AgentAssetMcpSignInStart = z.infer<typeof agentAssetMcpSignInStartSchema>;

const agentAssetMcpSignInResultSchema = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("completed") }),
  z.strictObject({ outcome: z.literal("failed"), message: z.string().min(1) }),
]);
export type AgentAssetMcpSignInResult = z.infer<typeof agentAssetMcpSignInResultSchema>;

const agentAssetMcpSignInResultInputSchema = z.strictObject({
  runnerId: runnerIdSchema,
  attemptId: z.string().min(1),
});
export type AgentAssetMcpSignInResultInput = z.infer<typeof agentAssetMcpSignInResultInputSchema>;

export const AGENT_ASSET_COMMAND_CONTRACTS = {
  list: {
    command: "agent_assets_list",
    inputSchema: agentAssetRuntimeInputSchema,
    responseSchema: runtimeAgentAssetsSchema,
  },
  mcpConnections: {
    command: "agent_assets_mcp_connections",
    inputSchema: agentAssetMcpConnectionsInputSchema,
    responseSchema: runtimeMcpConnectionsSchema,
  },
  save: {
    command: "agent_asset_save",
    inputSchema: agentAssetSaveInputSchema,
    responseSchema: agentAssetSaveResultSchema,
  },
  delete: {
    command: "agent_asset_delete",
    inputSchema: agentAssetDeleteInputSchema,
    responseSchema: agentAssetDeleteResultSchema,
  },
  setEnabled: {
    command: "agent_asset_set_enabled",
    inputSchema: agentAssetSetEnabledInputSchema,
    responseSchema: z.strictObject({ ok: z.literal(true) }),
  },
  mcpSignIn: {
    command: "agent_asset_mcp_sign_in",
    inputSchema: agentAssetMcpSignInInputSchema,
    responseSchema: agentAssetMcpSignInStartSchema,
  },
  mcpSignInResult: {
    command: "agent_asset_mcp_sign_in_result",
    inputSchema: agentAssetMcpSignInResultInputSchema,
    responseSchema: agentAssetMcpSignInResultSchema,
  },
} as const satisfies Record<string, SchemaCommandContract>;
