import { z } from "zod";
import type { AgentAssetSecretValue } from "../../ports/runtime-agent-asset-port";
import { stringMap, strings, text } from "./asset-store-support";
import type { McpEntryDialect } from "./config-table-store";
import type { JsonObject, NativeValue } from "./native-documents";

export const toSecretRecord = (
  values: ReadonlyArray<AgentAssetSecretValue>,
): JsonObject | undefined =>
  values.length === 0
    ? undefined
    : Object.fromEntries(values.map(({ key, value }) => [key, value]));

export const stringRecordField = z.record(z.string(), z.string()).optional();

const entryFieldsSchema = z.object({
  command: text,
  args: strings,
  env: stringMap,
  url: text,
  serverUrl: text,
  headers: stringMap,
  http_headers: stringMap,
});

type Transport = "stdio" | "remote";

const mcpDialectOf = (input: {
  headersKey: "headers" | "http_headers";
  commonKeys: ReadonlyArray<string>;
  keptKeys: ReadonlyArray<string>;
  off: McpEntryDialect["off"];
  legacyUrlKey?: "serverUrl";
  typeOf?: (transport: Transport, previous: JsonObject) => string;
}): McpEntryDialect => ({
  kind: "mcp_server",
  entrySchema: null,
  commonKeys: input.commonKeys,
  keptKeys: input.keptKeys,
  off: input.off,
  read: (value, native) => {
    const entry = entryFieldsSchema.parse(value);
    const url = entry.url ?? (input.legacyUrlKey ? entry[input.legacyUrlKey] : undefined);
    return {
      description: null,
      content: {
        kind: "mcp_server",
        transport: url === undefined ? "stdio" : "remote",
        command: entry.command ?? "",
        args: entry.args,
        env: entry.env,
        url: url ?? "",
        headers: entry[input.headersKey],
        native,
      },
    };
  },
  write: (draft, previous) => {
    const fields: { [key: string]: NativeValue | undefined } = {};
    if (input.typeOf) fields.type = input.typeOf(draft.transport, previous);
    return Object.assign(
      fields,
      draft.transport === "stdio"
        ? {
            command: draft.command,
            args: draft.args.length > 0 ? [...draft.args] : undefined,
            env: toSecretRecord(draft.env),
          }
        : { url: draft.url, [input.headersKey]: toSecretRecord(draft.headers) },
    );
  },
});

/** The remote transports of a Claude MCP entry. A save keeps the one that the entry has. */
const CLAUDE_REMOTE_TYPES = ["http", "streamable-http", "sse", "ws"];

export const claudeMcpDialect = mcpDialectOf({
  headersKey: "headers",
  commonKeys: ["type", "command", "args", "env", "url", "headers"],
  keptKeys: [],
  // Claude turns a server off in its settings files, not in the entry.
  off: null,
  typeOf: (transport, previous) => {
    if (transport === "stdio") return "stdio";
    const type = text.parse(previous.type);
    return type !== undefined && CLAUDE_REMOTE_TYPES.includes(type) ? type : "http";
  },
});

export const codexMcpDialect = mcpDialectOf({
  headersKey: "http_headers",
  commonKeys: ["command", "args", "env", "url", "http_headers"],
  keptKeys: ["enabled", "oauth"],
  off: { key: "enabled", value: false },
});

export const antigravityMcpDialect = mcpDialectOf({
  headersKey: "headers",
  commonKeys: ["command", "args", "env", "url", "serverUrl", "headers"],
  keptKeys: ["disabled", "oauth"],
  off: { key: "disabled", value: true },
  legacyUrlKey: "serverUrl",
});
