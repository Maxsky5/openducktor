import {
  parse as parseToml,
  patch as patchToml,
  stringify as stringifyToml,
} from "@decimalturn/toml-patch";
// The UMD entry of jsonc-parser loads its parts at runtime, so a host bundle cannot find them.
import {
  parse as parseJsonc,
  type ParseError,
  printParseErrorCode,
} from "jsonc-parser/lib/esm/main.js";
import { Document, isMap, isScalar, parseDocument } from "yaml";
import { z } from "zod";

export type NativeValue =
  | string
  | number
  | bigint
  | boolean
  | null
  | Date
  | NativeValue[]
  | { [key: string]: NativeValue };
export type JsonObject = { [key: string]: NativeValue };

const nativeValueSchema: z.ZodType<NativeValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.bigint(),
    z.boolean(),
    z.null(),
    z.date(),
    z.array(nativeValueSchema),
    z.record(z.string(), nativeValueSchema),
  ]),
);
const nativeObjectSchema = z.record(z.string(), nativeValueSchema);

export const isJsonObject = (value: NativeValue | undefined): value is JsonObject =>
  value instanceof Object && !Array.isArray(value) && !(value instanceof Date);

const decodeObject = (value: ReturnType<typeof JSON.parse>): JsonObject | null => {
  const parsed = nativeObjectSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

export class NativeDocumentError extends Error {
  override readonly name = "NativeDocumentError";
}

export const parseJsonDocument = (text: string, label: string): JsonObject => {
  if (text.trim() === "") return {};
  const errors: ParseError[] = [];
  const value = decodeObject(parseJsonc(text, errors, { allowTrailingComma: true }));
  const first = errors[0];
  if (first) {
    throw new NativeDocumentError(
      `${label} is not valid JSON: ${printParseErrorCode(first.error)} at offset ${first.offset}.`,
    );
  }
  if (!value) throw new NativeDocumentError(`${label} must hold a JSON object.`);
  return value;
};

export const readJsonPath = (
  document: JsonObject,
  path: ReadonlyArray<string>,
): NativeValue | undefined => {
  let current: NativeValue | undefined = document;
  for (const key of path) {
    if (!isJsonObject(current)) return undefined;
    current = current[key];
  }
  return current;
};

export const formatJsonFields = (fields: JsonObject): string =>
  Object.keys(fields).length === 0 ? "" : `${JSON.stringify(fields, null, 2)}\n`;

const tomlSyntaxError = (label: string, cause: unknown) => {
  const position = /\((\d+), (\d+)\)/u.exec(cause instanceof Error ? cause.message : "");
  return new NativeDocumentError(
    position
      ? `${label} is not valid TOML at line ${position[1]}, column ${position[2]}.`
      : `${label} is not valid TOML.`,
  );
};

export const parseTomlDocument = (text: string, label: string): JsonObject => {
  if (text.trim() === "") return {};
  let parsed: ReturnType<typeof parseToml>;
  try {
    parsed = parseToml(text);
  } catch (cause) {
    throw tomlSyntaxError(label, cause);
  }
  const value = decodeObject(parsed);
  if (!value) throw new NativeDocumentError(`${label} must hold a TOML table.`);
  return value;
};

export const patchTomlDocument = (text: string, updated: JsonObject): string => {
  try {
    return text.trim() === "" ? stringifyToml(updated) : patchToml(text, updated);
  } catch (cause) {
    throw tomlSyntaxError("The config file", cause);
  }
};

export const formatTomlFields = (fields: JsonObject): string =>
  Object.keys(fields).length === 0 ? "" : stringifyToml(fields);

export type MarkdownDocument = {
  readonly frontmatter: Document;
  readonly body: string;
};

/** The front matter block. Its closing `---` starts a line, as in gray-matter. */
const FRONTMATTER = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[^\S\r\n]*(?:\r?\n|$)/;

export const parseMarkdownDocument = (
  text: string,
  label: string,
  options: { readonly merge: boolean } = { merge: false },
): MarkdownDocument => {
  const match = FRONTMATTER.exec(text);
  const yamlText = match?.[1] ?? "";
  const body = match ? text.slice(match[0].length) : text;
  const frontmatter = parseYaml(yamlText, label, options.merge);
  return { frontmatter, body: body.replace(/^\r?\n/, "") };
};

/**
 * The retry of the OpenCode 2.2.5 Markdown parser (`packages/core/src/config/markdown.ts`): a front
 * matter line with an unquoted colon in its value, such as `description: Review: commits`, becomes
 * a YAML block scalar.
 */
const sanitizeFrontmatter = (text: string) => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text);
  const frontmatter = match?.[1];
  if (frontmatter === undefined) return text;
  const lines = frontmatter.split(/\r?\n/u).flatMap((line) => {
    if (line.trim().startsWith("#") || line.trim() === "" || /^\s+/u.test(line)) return [line];
    const entry = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.*)$/u.exec(line);
    const key = entry?.[1];
    const value = entry?.[2]?.trim() ?? "";
    const plain =
      value === "" ||
      value === ">" ||
      value === "|" ||
      value.startsWith('"') ||
      value.startsWith("'") ||
      !value.includes(":");
    return key === undefined || plain ? [line] : [`${key}: |-`, `  ${value}`];
  });
  return text.replace(frontmatter, () => lines.join("\n"));
};

export const parseOpenCodeMarkdownDocument = (raw: string, label: string): MarkdownDocument => {
  const text = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
  const options = { merge: true };
  try {
    return parseMarkdownDocument(text, label, options);
  } catch (cause) {
    const sanitized = sanitizeFrontmatter(text);
    if (sanitized === text) throw cause;
    try {
      return parseMarkdownDocument(sanitized, label, options);
    } catch {
      throw cause;
    }
  }
};

const parseYaml = (text: string, label: string, merge = false): Document => {
  const document = parseDocument(text, { merge });
  const error = document.errors[0];
  if (error) {
    const summary = error.message.split("\n")[0]?.replace(/:$/u, "");
    throw new NativeDocumentError(`${label} has invalid YAML: ${summary}.`);
  }
  if (document.contents !== null && !isMap(document.contents)) {
    throw new NativeDocumentError(`${label} must hold YAML key and value pairs.`);
  }
  return document;
};

export const yamlFields = (document: Document): JsonObject => decodeObject(document.toJS()) ?? {};

export const parseYamlDocument = (text: string, label: string): Document => parseYaml(text, label);

/** The text of the fields without the excluded paths, and without a map that only held them. */
export const formatYamlFields = (
  document: Document,
  excluded: ReadonlyArray<ReadonlyArray<string>>,
): string => {
  if (!isMap(document.contents)) return "";
  const copy = document.clone();
  for (const path of excluded) {
    copy.deleteIn(path);
    for (let depth = path.length - 1; depth > 0; depth -= 1) {
      const parent = copy.getIn(path.slice(0, depth), true);
      if (!isMap(parent) || parent.items.length > 0) break;
      copy.deleteIn(path.slice(0, depth));
    }
  }
  if (!isMap(copy.contents) || copy.contents.items.length === 0) return "";
  return copy.toString();
};

export const parseYamlFields = (text: string, label: string, merge = false): JsonObject =>
  yamlFields(parseYaml(text, label, merge));

export const renderMarkdownDocument = (input: {
  previous: Document | null;
  common: ReadonlyArray<readonly [string, NativeValue | undefined]>;
  nativeText: string;
  label: string;
  body: string;
}): string => {
  const native = parseYaml(input.nativeText, input.label);
  const nativeFields = yamlFields(native);
  const commonKeys = new Set(input.common.map(([key]) => key));
  const document = input.previous?.clone() ?? new Document({});
  if (!isMap(document.contents)) document.contents = document.createNode({});
  for (const key of Object.keys(yamlFields(document))) {
    if (!commonKeys.has(key) && !(key in nativeFields)) document.delete(key);
  }
  for (const [key, value] of input.common) {
    if (value === undefined) document.delete(key);
    else if (JSON.stringify(yamlFields(document)[key]) !== JSON.stringify(value)) {
      document.set(key, value);
    }
  }
  if (isMap(native.contents)) {
    for (const pair of native.contents.items) {
      const key = String(isScalar(pair.key) ? pair.key.value : pair.key);
      if (commonKeys.has(key)) continue;
      const before = yamlFields(document)[key];
      if (JSON.stringify(before) !== JSON.stringify(nativeFields[key])) {
        document.set(key, pair.value);
      }
    }
  }
  return markdownText(document, input.body.endsWith("\n") ? input.body : `${input.body}\n`);
};

export const markdownText = (frontmatter: Document, body: string) =>
  `---\n${frontmatter.contents === null ? "" : frontmatter.toString({ lineWidth: 0 })}---\n\n${body}`;

export const mergeNativeFields = (input: {
  previous: JsonObject;
  common: { readonly [key: string]: NativeValue | undefined };
  native: JsonObject;
  kept: ReadonlyArray<string>;
}) => {
  const result = new Map<string, NativeValue | undefined>();
  for (const [key, value] of Object.entries(input.previous)) {
    if (key in input.common) result.set(key, input.common[key]);
    else if (key in input.native) result.set(key, input.native[key]);
    else if (input.kept.includes(key)) result.set(key, value);
  }
  for (const [key, value] of Object.entries(input.common)) {
    if (!result.has(key)) result.set(key, value);
  }
  for (const [key, value] of Object.entries(input.native)) {
    if (!result.has(key) && !(key in input.common)) result.set(key, value);
  }
  return Object.fromEntries(
    [...result].filter((pair): pair is [string, NativeValue] => pair[1] !== undefined),
  );
};
