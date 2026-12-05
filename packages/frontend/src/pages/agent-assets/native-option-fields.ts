import type {
  AgentAssetNativeField,
  AgentAssetOptions,
  AgentAssetOptionValue,
  RuntimeKind,
} from "@openducktor/contracts";
import { agentAssetOptionKeys } from "@openducktor/core";

/** A native field with every runtime of the file that reads it. */
export type OptionField = AgentAssetNativeField & { runtimes: RuntimeKind[] };

type RuntimeFields = {
  /** The fields that the form edits, deprecated ones last. */
  options: OptionField[];
  /** The fields with an object value, which only the text can set. */
  textOnly: OptionField[];
  /** The fields that a field of the form writes. */
  setByForm: OptionField[];
};

/**
 * The fields that one runtime reads in a file that other runtimes can share. A key is an option
 * when every runtime of the file gives it a simple value, as the host decides. A dotted key is a
 * field in a nested object, such as `metadata.icon`.
 */
export const runtimeFields = (
  runtimeKind: RuntimeKind,
  byRuntime: ReadonlyArray<{ runtimeKind: RuntimeKind; fields: readonly AgentAssetNativeField[] }>,
): RuntimeFields => {
  const fields = new Map<string, OptionField>();
  const optionKeys = agentAssetOptionKeys(byRuntime.map((reader) => reader.fields));
  for (const { runtimeKind: reader, fields: readerFields } of byRuntime) {
    for (const field of readerFields) {
      const known = fields.get(field.key);
      if (known) known.runtimes.push(reader);
      else fields.set(field.key, { ...field, runtimes: [reader] });
    }
  }
  const runtimeOwn = [...fields.values()].filter((field) => field.runtimes.includes(runtimeKind));
  const own = runtimeOwn.filter((field) => field.setBy === undefined);
  return {
    setByForm: runtimeOwn.filter((field) => field.setBy !== undefined),
    options: own
      .filter((field) => optionKeys.has(field.key))
      .sort((left, right) => Number(left.deprecated) - Number(right.deprecated)),
    textOnly: own.filter((field) => !optionKeys.has(field.key)),
  };
};

/** The number of the options that the file sets. */
export const setCount = (options: readonly OptionField[], values: AgentAssetOptions): number =>
  options.filter((field) => values[field.key] !== undefined).length;

/** A list as the user types it: items split by commas. */
export const listText = (value: AgentAssetOptionValue): string =>
  Array.isArray(value) ? value.join(", ") : String(value);

export const listFromText = (text: string): string[] =>
  text
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");

const ACRONYMS = new Map([
  ["mcp", "MCP"],
  ["url", "URL"],
  ["uri", "URI"],
  ["id", "ID"],
  ["http", "HTTP"],
  ["oauth", "OAuth"],
  ["ttl", "TTL"],
  ["md", "MD"],
  ["env", "env"],
]);

/** A key as words, such as `Allowed tools` for `allowed-tools` or `Short description`. */
const words = (segment: string): string => {
  const text = segment
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[-_/\s]+/)
    .filter((word) => word !== "")
    .map((word) => ACRONYMS.get(word.toLowerCase()) ?? word.toLowerCase())
    .join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** The label of an option: the catalog label, or the words of the last part of its key. */
export const optionLabel = (field: Pick<AgentAssetNativeField, "key" | "label">): string =>
  field.label ?? words(field.key.split(".").at(-1) ?? field.key);

type OptionSection = { title: string | null; fields: OptionField[] };

/**
 * The options in sections: the top-level options first, then one section for each nested
 * object, such as `Interface` for `interface.*`, then the deprecated options.
 */
export const optionSections = (options: readonly OptionField[]): OptionSection[] => {
  const sections = new Map<string, OptionSection>([["", { title: null, fields: [] }]]);
  const deprecated: OptionField[] = [];
  for (const field of options) {
    if (field.deprecated) {
      deprecated.push(field);
      continue;
    }
    const [head, ...rest] = field.key.split(".");
    const name = rest.length > 0 && head ? head : "";
    const section = sections.get(name) ?? { title: words(name), fields: [] };
    section.fields.push(field);
    sections.set(name, section);
  }
  if (deprecated.length > 0)
    sections.set("deprecated", { title: "Deprecated", fields: deprecated });
  return [...sections.values()].filter((section) => section.fields.length > 0);
};

const DURATIONS = [
  ["h", 3_600_000],
  ["min", 60_000],
  ["s", 1000],
] as const;

/**
 * The value that the runtime uses when the option is not set, as the field shows it. A duration
 * adds the largest whole unit when it differs from the unit of the field, as in `30,000 · 30 s`.
 */
export const optionDefault = (field: AgentAssetNativeField): string | null => {
  if (field.default === undefined) return null;
  const amount = Number(field.default);
  if (!field.unit || !Number.isFinite(amount)) return field.default;
  const milliseconds = amount * (field.unit === "s" ? 1000 : 1);
  const text = amount.toLocaleString("en-US");
  const whole = DURATIONS.find(([, size]) => milliseconds >= size && milliseconds % size === 0);
  return whole && whole[0] !== field.unit
    ? `${text} · ${milliseconds / whole[1]} ${whole[0]}`
    : text;
};
