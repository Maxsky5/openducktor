import { expect, test } from "bun:test";
import {
  HOST_COMMAND_RESULT_SCHEMAS,
  hostChannelMessageSchema,
  hostEventEnvelopeSchema,
  REMOTE_PROTOCOL_VERSION,
} from "@openducktor/contracts";
import { z } from "zod";

/**
 * Host data that an older client of the same remote protocol version reads. Each change of this data
 * must follow the change rules in docs/remote-protocol-versioning.md. To record the current data after a
 * compatible change or a new protocol version, run:
 * `ODT_WRITE_WIRE_BASELINE=1 bun test src/wire-compatibility.test.ts` in `packages/host-client`.
 */
const BASELINE = new URL("./wire-baseline.json", import.meta.url).pathname;

const WIRE_SCHEMAS = {
  hostChannelMessage: hostChannelMessageSchema,
  hostEventEnvelope: hostEventEnvelopeSchema,
  ...Object.fromEntries(
    Object.entries(HOST_COMMAND_RESULT_SCHEMAS).map(([command, schema]) => [
      `result:${command}`,
      schema,
    ]),
  ),
};

type JsonSchema = {
  $ref?: string;
  $defs?: Record<string, JsonSchema>;
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  prefixItems?: JsonSchema[];
  additionalProperties?: JsonSchema | boolean;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  enum?: unknown[];
  const?: unknown;
};
/**
 * By path: the fields of an object, with `!` after a required field, and the values of an enum. A
 * list joins its entries with commas, so a baseline line stays short.
 */
type Facts = { objects: Record<string, string>; enums: Record<string, string> };
type Baseline = { protocolVersion: number; schemas: Record<string, Facts> };

const entries = (list: string | undefined): string[] => (list ? list.split(",") : []);

/** The fields and the required fields of an object fact. */
const objectFact = (list: string) => {
  const all = entries(list);
  return {
    fields: all.map((field) => field.replace(/!$/, "")),
    required: all.filter((field) => field.endsWith("!")).map((field) => field.slice(0, -1)),
  };
};

/** The name of a union branch: its first constant field, or its position. */
const branchName = (branch: JsonSchema, defs: Record<string, JsonSchema>, index: number) => {
  const resolved = branch.$ref ? defs[branch.$ref.replace("#/$defs/", "")] : branch;
  for (const [field, value] of Object.entries(resolved?.properties ?? {}))
    if (value.const !== undefined) return `${field}=${String(value.const)}`;
  return String(index);
};

/** The fields, required fields, and enum values of the host data, by path. */
const factsOf = (schema: z.ZodType): Facts => {
  // SAFETY: `toJSONSchema` returns a JSON Schema document, and `JsonSchema` names the keywords it reads.
  const root = z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
    cycles: "ref",
    reused: "ref",
  }) as JsonSchema;
  const defs = root.$defs ?? {};
  const facts: Facts = { objects: {}, enums: {} };
  const visit = (node: JsonSchema, path: string, refs: ReadonlySet<string>): void => {
    if (node.$ref) {
      const name = node.$ref.replace("#/$defs/", "");
      const target = defs[name];
      if (target && !refs.has(name)) visit(target, path, new Set([...refs, name]));
      return;
    }
    if (node.enum) {
      const values = new Set([...entries(facts.enums[path]), ...node.enum.map(String)]);
      facts.enums[path] = [...values].sort().join(",");
    }
    if (node.properties) {
      const required = new Set(node.required);
      facts.objects[path] = Object.keys(node.properties)
        .sort()
        .map((field) => (required.has(field) ? `${field}!` : field))
        .join(",");
      for (const [field, value] of Object.entries(node.properties))
        visit(value, `${path}.${field}`, refs);
    }
    if (node.items) visit(node.items, `${path}[]`, refs);
    node.prefixItems?.forEach((item, index) => visit(item, `${path}[${index}]`, refs));
    if (node.additionalProperties instanceof Object)
      visit(node.additionalProperties, `${path}{}`, refs);
    for (const branches of [node.anyOf, node.oneOf])
      branches?.forEach((branch, index) =>
        visit(branch, `${path}|${branchName(branch, defs, index)}`, refs),
      );
    node.allOf?.forEach((part) => visit(part, path, refs));
  };
  visit(root, "$", new Set());
  return facts;
};

/** The changes from `before` to `after` that break a client or a host of the same version. */
const breakingChanges = (before: Facts, after: Facts): string[] => {
  const changes: string[] = [];
  for (const [path, list] of Object.entries(before.objects)) {
    if (after.objects[path] === undefined) {
      changes.push(`${path} was removed.`);
      continue;
    }
    const old = objectFact(list);
    const current = objectFact(after.objects[path]);
    for (const field of old.fields)
      if (!current.fields.includes(field)) changes.push(`${path}.${field} was removed.`);
    for (const field of old.required)
      if (current.fields.includes(field) && !current.required.includes(field))
        changes.push(`${path}.${field} became optional. An older client requires it.`);
    for (const field of current.required)
      if (!old.required.includes(field))
        changes.push(`${path}.${field} is a new required field. An older host does not send it.`);
  }
  for (const [path, values] of Object.entries(before.enums)) {
    const current = after.enums[path];
    if (current === undefined) continue;
    for (const value of entries(values))
      if (!entries(current).includes(value)) changes.push(`${path} lost the value "${value}".`);
  }
  return changes;
};

const current = (): Baseline => ({
  protocolVersion: REMOTE_PROTOCOL_VERSION,
  schemas: Object.fromEntries(
    Object.entries(WIRE_SCHEMAS).map(([name, schema]) => [name, factsOf(schema)]),
  ),
});

test("streamed host data stays compatible inside the remote protocol version", async () => {
  // SAFETY: this test writes the baseline file from `current()`.
  const saved = (await Bun.file(BASELINE).json()) as Baseline;
  const now = current();
  const changes =
    saved.protocolVersion === now.protocolVersion
      ? Object.entries(saved.schemas).flatMap(([name, facts]) =>
          breakingChanges(facts, now.schemas[name] ?? { objects: {}, enums: {} }).map(
            (change) => `${name} ${change}`,
          ),
        )
      : [];
  if (process.env.ODT_WRITE_WIRE_BASELINE && changes.length === 0) {
    await Bun.write(BASELINE, `${JSON.stringify(now, null, 2)}\n`);
    await Bun.$`bunx oxfmt ${BASELINE}`.quiet();
    return;
  }
  // A breaking change needs a new protocol version. See docs/remote-protocol-versioning.md.
  expect(changes).toEqual([]);
  expect(saved.protocolVersion).toBe(REMOTE_PROTOCOL_VERSION);
});

test("the compatibility check finds breaking changes", () => {
  const before = factsOf(
    z.strictObject({
      kind: z.enum(["a", "b"]),
      name: z.string(),
      note: z.string().optional(),
    }),
  );
  const after = factsOf(
    z.strictObject({
      kind: z.enum(["a", "c"]),
      note: z.string(),
      added: z.string().optional(),
      required: z.number(),
    }),
  );
  expect(breakingChanges(before, after)).toEqual([
    "$.name was removed.",
    "$.note is a new required field. An older host does not send it.",
    "$.required is a new required field. An older host does not send it.",
    '$.kind lost the value "b".',
  ]);
  expect(breakingChanges(before, before)).toEqual([]);
});
