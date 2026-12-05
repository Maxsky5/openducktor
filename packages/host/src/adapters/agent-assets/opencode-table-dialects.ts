import { OPENCODE_MODEL, requireModelChoice } from "./agent-asset-settings";
import { z } from "zod";
import { strings, stringMap, text } from "./asset-store-support";
import type { McpEntryDialect, TableEntryDialect } from "./config-table-store";
import { stringRecordField, toSecretRecord } from "./mcp-table-dialects";
import type { JsonObject } from "./native-documents";

const openCodeEntrySchema = z.object({
  type: text,
  command: strings,
  environment: stringMap,
  url: text,
  headers: stringMap,
});

const openCodeMcpDialectOf = (input: {
  entrySchema: z.ZodType;
  off: { readonly key: string; readonly value: boolean };
  validate: NonNullable<McpEntryDialect["validate"]>;
}): McpEntryDialect => ({
  kind: "mcp_server",
  entrySchema: input.entrySchema,
  validate: input.validate,
  commonKeys: ["type", "command", "environment", "url", "headers"],
  keptKeys: [input.off.key, "oauth"],
  off: input.off,
  read: (value, native) => {
    const entry = openCodeEntrySchema.parse(value);
    return {
      description: null,
      content: {
        kind: "mcp_server",
        transport: entry.type === "remote" ? "remote" : "stdio",
        command: entry.command[0] ?? "",
        args: entry.command.slice(1),
        env: entry.environment,
        url: entry.url ?? "",
        headers: entry.headers,
        native,
      },
    };
  },
  write: (draft) =>
    draft.transport === "stdio"
      ? {
          type: "local",
          command: [draft.command, ...draft.args],
          environment: toSecretRecord(draft.env),
        }
      : { type: "remote", url: draft.url, headers: toSecretRecord(draft.headers) },
});

/*
 * The field rules of OpenCode 2.4: `Mcp.LocalConfig` and `Mcp.RemoteConfig` in
 * `packages/schema/src/mcp.ts`, and `ConfigMCPV1` in `packages/core/src/v1/config/mcp.ts`. OpenCode
 * drops an entry that breaks them, and ignores unknown fields.
 */
const positiveInt = z.number().int().positive();
const callbackPort = z.number().int().min(1).max(65535).optional();
const timeouts = z.looseObject({
  startup: positiveInt.optional(),
  catalog: positiveInt.optional(),
  execution: positiveInt.optional(),
});

const protocolField = z.enum(["legacy", "auto", "2026-07-28"]).optional();

const v2Common = {
  disabled: z.boolean().optional(),
  codemode: z.boolean().optional(),
  timeout: timeouts.optional(),
  protocol: protocolField,
};

const openCodeEntryTypes = z.discriminatedUnion("type", [
  z.looseObject({
    ...v2Common,
    type: z.literal("local"),
    command: z.array(z.string()),
    cwd: z.string().optional(),
    environment: stringRecordField,
  }),
  z.looseObject({
    ...v2Common,
    type: z.literal("remote"),
    url: z.string(),
    headers: stringRecordField,
    oauth: z
      .union([
        z.looseObject({
          client_id: z.string().optional(),
          client_secret: z.string().optional(),
          scope: z.string().optional(),
          callback_port: callbackPort,
          redirect_uri: z.string().optional(),
          auth_server_metadata_url: z.string().optional(),
        }),
        z.literal(false),
      ])
      .optional(),
  }),
]);

export const openCodeMcpDialect = openCodeMcpDialectOf({
  entrySchema: openCodeEntryTypes,
  off: { key: "disabled", value: true },
  validate: () => [],
});

const v1Common = {
  enabled: z.boolean().optional(),
  codemode: z.boolean().optional(),
  timeout: positiveInt.optional(),
};

const openCodeV1EntryTypes = z.discriminatedUnion("type", [
  z.looseObject({
    ...v1Common,
    type: z.literal("local"),
    command: z.array(z.string()),
    cwd: z.string().optional(),
    environment: stringRecordField,
  }),
  z.looseObject({
    ...v1Common,
    type: z.literal("remote"),
    url: z.string(),
    headers: stringRecordField,
    oauth: z
      .union([
        z.looseObject({
          clientId: z.string().optional(),
          clientSecret: z.string().optional(),
          scope: z.string().optional(),
          callbackPort,
          redirectUri: z.string().optional(),
        }),
        z.literal(false),
      ])
      .optional(),
  }),
]);

/** The options of a `mcp.servers` entry that a V1 entry does not have. */
const V2_ONLY_OPTIONS = [
  "timeout.startup",
  "timeout.catalog",
  "timeout.execution",
  "protocol",
  "pool",
];

export const openCodeV1McpDialect = openCodeMcpDialectOf({
  entrySchema: openCodeV1EntryTypes,
  off: { key: "enabled", value: false },
  validate: (_model, options) => {
    const set = V2_ONLY_OPTIONS.filter((key) => options[key] !== undefined);
    return set.length === 0
      ? []
      : [
          {
            runtimeKind: null,
            field: "nativeText",
            message: `This server is in the older \`mcp\` table of OpenCode, which does not read ${set.join(", ")}. Set \`timeout\` in milliseconds in the other fields instead.`,
          },
        ];
  },
});

const isServerDefinition = (value: JsonObject) => value.type === "local" || value.type === "remote";

const booleanSchema = z.boolean();

const isEnabledOnlyLegacy = (value: JsonObject) =>
  value.type === undefined && booleanSchema.safeParse(value.enabled).success;

/**
 * Whether a member of `mcp` is a V1 server, as OpenCode decides it. OpenCode first skips a legacy
 * member without `type` and with a Boolean `enabled`. `servers` and `timeout` are V2 keys unless
 * they hold a server definition themselves.
 */
export const isOpenCodeV1McpEntry = (key: string, value: JsonObject) =>
  !isEnabledOnlyLegacy(value) &&
  ((key !== "servers" && key !== "timeout") || isServerDefinition(value));

/**
 * `mcp.servers` holds V2 servers, unless OpenCode skips it as a legacy member or it is a V1 server
 * named `servers`.
 */
export const isOpenCodeV2McpTable = (servers: JsonObject) =>
  !isEnabledOnlyLegacy(servers) && !isServerDefinition(servers);

export const isOpenCodeV2McpEntry = (_key: string, value: JsonObject) => isServerDefinition(value);

const agentEntrySchema = z.object({
  description: text,
  system: text,
});

export const openCodeAgentDialect: TableEntryDialect<"subagent"> = {
  kind: "subagent",
  entrySchema: null,
  commonKeys: ["description", "system", ...OPENCODE_MODEL.keys],
  keptKeys: ["disabled"],
  off: { key: "disabled", value: true },
  read: (value, native) => {
    const fields = agentEntrySchema.parse(value);
    return {
      description: fields.description ?? null,
      content: {
        kind: "subagent",
        instructions: fields.system ?? "",
        model: OPENCODE_MODEL.read(value),
        native,
      },
    };
  },
  write: (draft, _previous, model) => ({
    description: draft.description,
    system: draft.instructions,
    ...OPENCODE_MODEL.write(requireModelChoice(model)),
  }),
  validate: (model) => OPENCODE_MODEL.validate(requireModelChoice(model)),
};
