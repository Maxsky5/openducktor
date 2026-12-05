import { wireFallbacks } from "@openducktor/contracts";
import { z, type JSONType } from "zod";

/**
 * A newer host can add fields, enum values, and union variants in the same remote protocol version.
 * So a client reads host data with these rules:
 *
 * - An object drops unknown fields, also when its contract schema is strict.
 * - A list drops an item that has a value that this client does not know.
 * - A union without a discriminator takes the branch that drops the fewest unknown fields.
 * - A value that `wireFallbacks` lists reads a value that this client does not know as its fallback.
 * - All other failures stay failures.
 *
 * The host still checks client input with the strict contract schemas.
 */

type Schema = z.core.$ZodType;

const readers = new WeakMap<Schema, Schema>();
/** The list items that the current `readWire` call dropped. A parse runs synchronously. */
let droppedItems = 0;
/** Schemas whose reader is under construction. A recursive schema refers back to one of them. */
const building = new Set<Schema>();

/**
 * True when the issue comes from a value that this client does not know: an enum value, a literal,
 * a template literal, or a union variant of a newer host. A missing value is not such a value.
 */
const isUnknownValue = (issue: z.core.$ZodIssue): boolean => {
  if (issue.code === "invalid_value") return issue.input !== undefined;
  if (issue.code === "invalid_format")
    return issue.format === "template_literal" && issue.input !== undefined;
  if (issue.code !== "invalid_union") return false;
  // A discriminated union reports an unknown discriminator with no branch errors.
  if (issue.errors.length === 0)
    return (
      "discriminator" in issue &&
      issue.input instanceof Object &&
      Object.hasOwn(issue.input, String(issue.discriminator))
    );
  // Each branch refused a value, such as its tag. Its other issues follow from that value.
  return issue.errors.every((branch) => branch.some(isUnknownValue));
};

/** True when every issue comes from a value that this client does not know. */
const isUnknownValueFailure = (issues: readonly z.core.$ZodIssue[]): boolean =>
  issues.length > 0 && issues.every(isUnknownValue);

/** Issues keep their input, so `isUnknownValue` can tell a new value from a missing value. */
const parse = <Read extends Schema>(schema: Read, value: z.core.input<Read>) =>
  z.safeParse(schema, value, { reportInput: true });

/**
 * A list that reads each item alone. It keeps the checks of `list`, such as its length, also for
 * the items that stay after it drops newer items.
 */
const tolerantList = (list: Schema, element: Schema): Schema => {
  const checked = z.core.clone(
    z.array(z.unknown()),
    z.util.mergeDefs(list._zod.def, { element: z.unknown() }),
  );
  return z.pipe(
    checked,
    z.transform((items, context) => {
      const kept: z.core.output<Schema>[] = [];
      for (const [index, item] of items.entries()) {
        const result = parse(element, item);
        if (result.success) {
          kept.push(result.data);
          continue;
        }
        if (isUnknownValueFailure(result.error.issues)) {
          droppedItems += 1;
          continue;
        }
        // The item fails for a reason other than a newer value, so the list fails.
        for (const issue of result.error.issues)
          context.issues.push({
            code: "custom",
            message: issue.message,
            path: [index, ...issue.path],
            input: item,
          });
      }
      if (kept.length < items.length && !z.safeParse(checked, kept).success)
        context.issues.push({
          code: "custom",
          message: "The list breaks its checks without its newer items.",
          input: kept,
        });
      return kept;
    }),
  );
};

/** The field names of an object schema, or null for another schema. */
const fieldsOf = (schema: Schema): ReadonlySet<string> | null => {
  // SAFETY: every Zod schema is one of the `$ZodTypes` kinds that `def.type` names.
  const def = (schema as z.core.$ZodTypes)._zod.def;
  if (def.type === "pipe") return fieldsOf(def.in);
  return def.type === "object" ? new Set(Object.keys(def.shape)) : null;
};

/**
 * A union without a discriminator. A strict branch matched only its own fields, but a branch that
 * drops unknown fields can match the fields of another branch. So the union takes the branch that
 * drops the fewest fields, and the first such branch on a tie.
 */
const tolerantUnion = (options: readonly Schema[]): Schema => {
  const fields = options.map(fieldsOf);
  return z.unknown().transform((input, context) => {
    // A branch that fails or loses to another branch does not count its dropped items.
    const start = droppedItems;
    let best:
      | { data: z.core.output<Schema>; unknownFields: number; droppedItems: number }
      | undefined;
    const errors: z.core.$ZodIssue[][] = [];
    const keys = input instanceof Object ? Object.keys(input) : [];
    for (const [index, option] of options.entries()) {
      droppedItems = start;
      const result = parse(option, input);
      if (!result.success) {
        errors.push(result.error.issues);
        continue;
      }
      const known = fields[index];
      const unknownFields = known ? keys.filter((key) => !known.has(key)).length : 0;
      if (unknownFields === 0) return result.data;
      if (!best || unknownFields < best.unknownFields)
        best = { data: result.data, unknownFields, droppedItems };
    }
    if (best) {
      droppedItems = best.droppedItems;
      return best.data;
    }
    droppedItems = start;
    context.issues.push({ code: "invalid_union", errors, input });
    return z.NEVER;
  });
};

/** The fallback of a value that `wireFallbacks` lists. */
type WireFallback = { fallback: z.core.output<Schema> };

/** A value that reads a value of a newer host as its fallback, and keeps its other failures. */
const withFallback = (schema: Schema, { fallback }: WireFallback): Schema =>
  z.unknown().transform((input, context) => {
    const result = parse(schema, input);
    if (result.success) return result.data;
    if (isUnknownValueFailure(result.error.issues)) return fallback;
    for (const issue of result.error.issues)
      context.issues.push({ code: "custom", message: issue.message, path: issue.path, input });
    return z.NEVER;
  });

type FieldSchemas = Readonly<Record<string, Schema>>;

const tolerantFields = (fields: FieldSchemas) => {
  const next = Object.fromEntries(
    Object.entries(fields).map(([field, value]) => [field, tolerant(value)]),
  );
  return { next, changed: Object.keys(fields).some((field) => next[field] !== fields[field]) };
};

/** New children of a schema definition, by definition key. */
type DefinitionChanges = Readonly<
  Record<string, Schema | readonly Schema[] | FieldSchemas | (() => Schema) | null | undefined>
>;

/** The reader of `schema`, or `schema` itself when its reader would read the same values. */
const build = (schema: Schema): Schema => {
  const fallback = wireFallbacks.get(schema);
  if (fallback) return withFallback(schema, fallback);
  // SAFETY: every Zod schema is one of the `$ZodTypes` kinds that `def.type` names.
  const def = (schema as z.core.$ZodTypes)._zod.def;
  const clone = (changes: DefinitionChanges): Schema =>
    z.core.clone(schema, z.util.mergeDefs(def, changes));
  switch (def.type) {
    case "object": {
      const fields = tolerantFields(def.shape);
      const strict = def.catchall?._zod.def.type === "never";
      const catchall = def.catchall && !strict ? tolerant(def.catchall) : undefined;
      if (!strict && !fields.changed && catchall === def.catchall) return schema;
      // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- Zod names the object fields `shape`.
      return clone({ shape: fields.next, catchall });
    }
    case "array":
      return tolerantList(schema, tolerant(def.element));
    case "union": {
      const options = def.options.map(tolerant);
      if (options.every((option, index) => option === def.options[index])) return schema;
      return "discriminator" in def ? clone({ options }) : tolerantUnion(options);
    }
    case "intersection": {
      const left = tolerant(def.left);
      const right = tolerant(def.right);
      return left === def.left && right === def.right ? schema : clone({ left, right });
    }
    case "tuple": {
      const items = def.items.map(tolerant);
      const rest = def.rest ? tolerant(def.rest) : null;
      const same = items.every((item, index) => item === def.items[index]) && rest === def.rest;
      return same ? schema : clone({ items, rest });
    }
    case "record": {
      const valueType = tolerant(def.valueType);
      return valueType === def.valueType ? schema : clone({ valueType });
    }
    case "pipe": {
      const input = tolerant(def.in);
      const output = tolerant(def.out);
      return input === def.in && output === def.out ? schema : clone({ in: input, out: output });
    }
    case "lazy":
      return clone({ getter: () => tolerant(def.getter()) });
    case "optional":
    case "nullable":
    case "default":
    case "readonly": {
      const innerType = tolerant(def.innerType);
      return innerType === def.innerType ? schema : clone({ innerType });
    }
    default:
      return schema;
  }
};

const tolerant = (schema: Schema): Schema => {
  const cached = readers.get(schema);
  if (cached) return cached;
  // A recursive schema reads through its reader, which exists after its construction ends.
  if (building.has(schema)) return z.lazy(() => tolerant(schema));
  building.add(schema);
  try {
    const reader = build(schema);
    readers.set(schema, reader);
    return reader;
  } finally {
    building.delete(schema);
  }
};

/**
 * One read of host data: the value, a value of a newer host that this client does not know, or
 * invalid data.
 */
export type WireRead<Value> =
  /** `dropped` is true when the value lost list items with values that this client does not know. */
  | { status: "read"; data: Value; dropped: boolean }
  | { status: "newer" }
  | { status: "invalid"; error: z.ZodError };

/** Reads data of a host of this build with the contract schema only, so data that it does not know fails. */
export const readExact = <Contract extends z.ZodType>(
  schema: Contract,
  value: JSONType,
): WireRead<z.output<Contract>> => {
  const result = schema.safeParse(value);
  if (result.success) return { status: "read", data: result.data, dropped: false };
  return { status: "invalid", error: result.error };
};

/** Reads host data of `schema` under the rules of this module. */
export const readWire = <Contract extends z.ZodType>(
  schema: Contract,
  value: JSONType,
): WireRead<z.output<Contract>> => {
  // Data of a host of this version passes the contract schema, and keeps its compiled fast path.
  const exact = readExact(schema, value);
  if (exact.status === "read") return exact;
  droppedItems = 0;
  const result = parse(tolerant(schema), value);
  if (result.success) {
    // SAFETY: a reader parses to the output of its schema. It only drops fields and list items.
    const data = result.data as z.output<Contract>;
    return { status: "read", data, dropped: droppedItems > 0 };
  }
  // A check across a list, such as a count, fails once a newer item is gone.
  if (droppedItems > 0 || isUnknownValueFailure(result.error.issues)) return { status: "newer" };
  return { status: "invalid", error: result.error };
};
