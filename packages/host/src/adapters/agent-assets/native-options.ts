import type {
  AgentAssetKind,
  AgentAssetNativeFields,
  AgentAssetOptions,
  AgentAssetOptionValue,
  RuntimeKind,
} from "@openducktor/contracts";
import { agentAssetOptionKeys } from "@openducktor/core";
import { z } from "zod";
import { CODEX_SKILL_POLICY_FILE } from "./agent-asset-settings";
import { ANTIGRAVITY_NATIVE_FIELDS } from "./antigravity-native-fields";
import { CLAUDE_NATIVE_FIELDS } from "./claude-native-fields";
import { CODEX_NATIVE_FIELDS } from "./codex-native-fields";
import { isJsonObject, type JsonObject, type NativeValue, readJsonPath } from "./native-documents";
import { OPENCODE_NATIVE_FIELDS } from "./opencode-native-fields";

/**
 * The runtime options of a definition: the known native fields with a simple value. The form edits
 * them as fields. A dotted key is a field in a nested object, such as `metadata.icon`. A field with
 * an object value stays in the native text, with the fields of the object that are not options.
 */

const NATIVE_FIELDS = {
  claude: CLAUDE_NATIVE_FIELDS,
  codex: CODEX_NATIVE_FIELDS,
  opencode: OPENCODE_NATIVE_FIELDS,
  antigravity: ANTIGRAVITY_NATIVE_FIELDS,
} satisfies Record<RuntimeKind, AgentAssetNativeFields>;

/**
 * The options of a Codex skill that Codex reads in `agents/openai.yaml`, not in `SKILL.md`. The
 * Codex skill policy writes them there.
 */
export const CODEX_POLICY_OPTION_KEYS = [...agentAssetOptionKeys([CODEX_NATIVE_FIELDS.skill])]
  .filter((key) =>
    CODEX_NATIVE_FIELDS.skill.some(
      (field) => field.key === key && field.file === CODEX_SKILL_POLICY_FILE,
    ),
  )
  .sort();

/** The keys that every reader of a file reads as a simple value. */
export const optionKeysOf = (readers: ReadonlyArray<RuntimeKind>, kind: AgentAssetKind): string[] =>
  [...agentAssetOptionKeys(readers.map((reader) => NATIVE_FIELDS[reader][kind]))].sort();

export const optionPath = (key: string): string[] => key.split(".");

const optionValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);

const optionValue = (value: NativeValue | undefined): AgentAssetOptionValue | undefined => {
  const parsed = optionValueSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

/** The options that the fields set. A value of another shape stays in the native text. */
export const readOptions = (fields: JsonObject, keys: ReadonlyArray<string>): AgentAssetOptions =>
  Object.fromEntries(
    keys.flatMap((key) => {
      const value = optionValue(readJsonPath(fields, optionPath(key)));
      return value === undefined ? [] : [[key, value]];
    }),
  );

const without = (fields: JsonObject, path: ReadonlyArray<string>): JsonObject => {
  const [head, ...rest] = path;
  if (head === undefined || !(head in fields)) return fields;
  const { [head]: value, ...others } = fields;
  if (rest.length === 0) return others;
  if (!isJsonObject(value)) return fields;
  const inner = without(value, rest);
  return Object.keys(inner).length === 0 ? others : { ...fields, [head]: inner };
};

/** The fields without the options, and without an object that only held options. */
export const withoutOptions = (fields: JsonObject, options: AgentAssetOptions): JsonObject =>
  Object.keys(options).reduce((rest, key) => without(rest, optionPath(key)), fields);

const withValue = (
  fields: JsonObject,
  path: ReadonlyArray<string>,
  value: NativeValue,
): JsonObject => {
  const [head, ...rest] = path;
  if (head === undefined) return fields;
  if (rest.length === 0) return { ...fields, [head]: value };
  const inner = fields[head];
  return { ...fields, [head]: withValue(isJsonObject(inner) ? inner : {}, rest, value) };
};

/** The object with the keys that the previous object had in their previous order, then the new keys. */
const inOrderOf = (previous: NativeValue | undefined, next: JsonObject): JsonObject => {
  if (!isJsonObject(previous)) return next;
  const order = new Map(Object.keys(previous).map((key, index) => [key, index]));
  const rank = (key: string) => order.get(key) ?? order.size;
  return Object.fromEntries(
    Object.entries(next)
      .sort(([left], [right]) => rank(left) - rank(right))
      .map(([key, value]) => [key, isJsonObject(value) ? inOrderOf(previous[key], value) : value]),
  );
};

/** True when the native text sets the field of an option, or a value in place of its object. */
const inText = (native: JsonObject, path: ReadonlyArray<string>): boolean => {
  let current: NativeValue | undefined = native;
  for (const key of path) {
    if (!isJsonObject(current)) return true;
    current = current[key];
    if (current === undefined) return false;
  }
  return true;
};

/**
 * The top-level fields that the options change in a write. An option that the form removed has no
 * value in the result. An object holds the fields that the native text gives it and the options in
 * it. The renderers keep a field that keeps its value as it is in the file. A field that the native
 * text sets belongs to the text.
 */
export const optionChanges = (
  keys: ReadonlyArray<string>,
  options: AgentAssetOptions,
  previous: JsonObject,
  native: JsonObject,
): Array<readonly [string, NativeValue | undefined]> => {
  const changes = new Map<string, NativeValue | undefined>();
  for (const key of keys) {
    const path = optionPath(key);
    const [top] = path;
    if (top === undefined || inText(native, path)) continue;
    const next = options[key];
    if (path.length === 1) {
      if (next !== undefined) changes.set(top, next);
      else if (optionValue(previous[top]) !== undefined) changes.set(top, undefined);
      continue;
    }
    const known = changes.get(top);
    const base = isJsonObject(known) ? known : isJsonObject(native[top]) ? native[top] : {};
    if (next !== undefined) changes.set(top, withValue({ [top]: base }, path, next)[top]);
    else if (!changes.has(top) && readJsonPath(previous, path) !== undefined) {
      changes.set(top, Object.keys(base).length > 0 ? base : undefined);
    }
  }
  return [...changes].map(([key, value]) => [
    key,
    isJsonObject(value) ? inOrderOf(previous[key], value) : value,
  ]);
};

/** The options that a native text sets again, so the form owns them twice. */
export const optionsInText = (fields: JsonObject, options: AgentAssetOptions): string[] =>
  Object.keys(options).filter((key) => inText(fields, optionPath(key)));
