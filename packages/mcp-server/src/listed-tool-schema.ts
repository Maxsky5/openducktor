import { z } from "zod";
import {
  isoTimestampSchema,
  ODT_CROSS_WORKSPACE_TOOL_NAMES,
  ODT_TOOL_SCHEMAS,
  ODT_WORKSPACE_SCOPED_TOOL_NAMES,
} from "@openducktor/contracts";

const jsonObjectSchema = z.record(z.string(), z.json());

export type RegisteredToolName = keyof typeof ODT_TOOL_SCHEMAS;
type ListedToolSchema = z.infer<typeof listedToolSchemaSchema>;

// A bound session can still point a cross-workspace tool at another workspace, so it keeps the field.
const CROSS_WORKSPACE_TOOL_NAMES = new Set<string>(ODT_CROSS_WORKSPACE_TOOL_NAMES);
/** The tools whose workspace a bound session cannot choose. */
export const WORKSPACE_BOUND_TOOL_NAMES = new Set<RegisteredToolName>(
  ODT_WORKSPACE_SCOPED_TOOL_NAMES.filter((name) => !CROSS_WORKSPACE_TOOL_NAMES.has(name)),
);
const listedToolSchemaSchema = z.intersection(
  jsonObjectSchema,
  z.object({
    properties: jsonObjectSchema.optional(),
    required: z.array(z.string()).optional(),
  }),
);

const removeWorkspaceId = (jsonSchema: ListedToolSchema): ListedToolSchema => {
  const { workspaceId: _workspaceId, ...properties } = jsonSchema.properties ?? {};

  const nextSchema = {
    ...jsonSchema,
    properties,
  };
  if (Array.isArray(jsonSchema.required)) {
    nextSchema.required = jsonSchema.required.filter((key) => key !== "workspaceId");
  }
  return listedToolSchemaSchema.parse(nextSchema);
};

type JsonObject = z.infer<typeof jsonObjectSchema>;
type JsonValue = JsonObject[string];

/** Keys that cost model tokens and guide no call. The server still validates input with them. */
const DROPPED_SCHEMA_KEYS = new Set(["$schema", "maxLength", "maxItems"]);
/** Keys whose value is one schema or a list of schemas. */
const NESTED_SCHEMA_KEYS = new Set(["items", "anyOf", "oneOf", "additionalProperties"]);
/** Keys whose value maps names to schemas. */
const SCHEMA_MAP_KEYS = new Set(["properties", "$defs"]);

const compactSchemaValue = (value: JsonValue): JsonValue => {
  if (Array.isArray(value)) return value.map(compactSchemaValue);
  const schema = jsonObjectSchema.safeParse(value);
  return schema.success ? compactListedSchema(schema.data) : value;
};

/** A nullable union: a value schema, then the null schema. */
const nullableUnionSchema = z.tuple([
  jsonObjectSchema,
  z.strictObject({ type: z.literal("null") }),
]);

/**
 * Writes `anyOf: [{ type: "string", ... }, { type: "null" }]` as `type: ["string", "null"]`, the
 * shorter form of the same nullable schema. A value schema with a constant or a type list stays.
 */
const mergeNullableUnion = (schema: JsonObject): JsonObject => {
  const { anyOf, ...rest } = schema;
  const union = nullableUnionSchema.safeParse(anyOf);
  if (!union.success) return schema;
  const [value] = union.data;
  const type = z.string().safeParse(value.type);
  if (!type.success || value.const !== undefined) return schema;
  const merged: JsonObject = { ...rest, ...value, type: [type.data, "null"] };
  const values = z.array(z.json()).safeParse(value.enum);
  if (values.success) merged.enum = [...values.data, null];
  return merged;
};

/**
 * Drops the parts of a listed schema that cost model tokens and guide no call: the `$schema` URL,
 * the pattern of a UUID format, size limits, non-empty string limits, and closed object markers.
 * The server still rejects an unknown or empty field. Codex shows input and output schemas to the
 * model.
 */
const compactListedSchema = (schema: JsonObject): JsonObject => {
  const compact: JsonObject = {};
  for (const [key, value] of Object.entries(schema)) {
    const dropped =
      DROPPED_SCHEMA_KEYS.has(key) ||
      (key === "minLength" && value === 1) ||
      (key === "additionalProperties" && value === false) ||
      (key === "pattern" && schema.format === "uuid") ||
      (key === "maximum" && value === Number.MAX_SAFE_INTEGER);
    if (dropped) continue;
    if (SCHEMA_MAP_KEYS.has(key)) {
      const schemas = jsonObjectSchema.parse(value);
      compact[key] = Object.fromEntries(
        Object.entries(schemas).map(([name, nested]) => [name, compactSchemaValue(nested)]),
      );
    } else {
      compact[key] = NESTED_SCHEMA_KEYS.has(key) ? compactSchemaValue(value) : value;
    }
  }
  return mergeNullableUnion(compact);
};

const toListedSchema = (schema: z.ZodType, io: "input" | "output"): ListedToolSchema => {
  const json = z.toJSONSchema(schema, {
    io,
    override({ zodSchema, jsonSchema }) {
      // The two timestamp patterns allow seconds to be omitted. Keep validation on the bridge.
      if (io === "output" && zodSchema === isoTimestampSchema) {
        delete jsonSchema.anyOf;
        jsonSchema.type = "string";
        jsonSchema.description = "ISO 8601 timestamp";
      }
    },
  });
  return listedToolSchemaSchema.parse(compactListedSchema(jsonObjectSchema.parse(json)));
};

/** The input schema of a tool. `odt_search_tasks` names the active states of the host workflows. */
const hintedInputSchema = (
  toolName: RegisteredToolName,
  activeStatuses: readonly string[],
): z.ZodType => {
  if (toolName !== "odt_search_tasks") return ODT_TOOL_SCHEMAS[toolName];
  const search = ODT_TOOL_SCHEMAS.odt_search_tasks;
  return search.safeExtend({
    status: z.enum(activeStatuses).optional().describe("A state that is not terminal."),
  });
};

/**
 * The listed input schema of a tool. It names the active states of the host workflows as a hint.
 * The server validates input with the generic schema, and the host checks the values against the
 * task workflow.
 */
export const getListedToolInputSchema = (
  toolName: RegisteredToolName,
  options: { hideWorkspaceId: boolean; activeStatuses: readonly string[] },
): ListedToolSchema => {
  const jsonSchema = toListedSchema(hintedInputSchema(toolName, options.activeStatuses), "input");

  if (toolName === "odt_start_subagent") {
    // Models sometimes repeat effort at the root or copy display names into model.
    jsonSchema.additionalProperties = false;
    const model = jsonObjectSchema.parse(jsonSchema.properties?.model);
    jsonSchema.properties = {
      ...jsonSchema.properties,
      model: { ...model, additionalProperties: false },
    };
  }
  if (options.hideWorkspaceId && WORKSPACE_BOUND_TOOL_NAMES.has(toolName)) {
    return removeWorkspaceId(jsonSchema);
  }

  return jsonSchema;
};

export const getListedToolOutputSchema = (outputSchema: z.ZodType): ListedToolSchema =>
  toListedSchema(outputSchema, "output");

/** The listed input schema of a tool that has no workspace input, such as a workflows tool. */
export const getListedPlainInputSchema = (inputSchema: z.ZodType): ListedToolSchema =>
  toListedSchema(inputSchema, "input");
