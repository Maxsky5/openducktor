import { editJsonDocument } from "./jsonc-edits";
import {
  formatJsonFields,
  formatTomlFields,
  isJsonObject,
  type JsonObject,
  type NativeValue,
  parseJsonDocument,
  parseTomlDocument,
  patchTomlDocument,
  readJsonPath,
} from "./native-documents";

export type ConfigDocumentCodec = {
  readonly format: "json" | "toml";
  parse(text: string, label: string): JsonObject;
  readonly unreadableIsReadOnly?: boolean;
  setEntry(
    text: string,
    section: ReadonlyArray<string>,
    key: string,
    value: JsonObject | undefined,
  ): string;
  setEntryField(
    text: string,
    section: ReadonlyArray<string>,
    key: string,
    field: string,
    value: NativeValue | undefined,
  ): string;
  formatFields(fields: JsonObject): string;
};

export const jsonConfigCodec: ConfigDocumentCodec = {
  format: "json",
  parse: parseJsonDocument,
  setEntry: (text, section, key, value) => editJsonDocument(text, [...section, key], value),
  setEntryField: (text, section, key, field, value) =>
    editJsonDocument(text, [...section, key, field], value),
  formatFields: formatJsonFields,
};

export const openCodeConfigCodec: ConfigDocumentCodec = {
  ...jsonConfigCodec,
  unreadableIsReadOnly: true,
};

const setTomlEntry: ConfigDocumentCodec["setEntry"] = (text, section, key, value) => {
  const document = parseTomlDocument(text, "The config file");
  let table = document;
  for (const part of section) {
    const next = table[part];
    const child = isJsonObject(next) ? next : {};
    table[part] = child;
    table = child;
  }
  if (value === undefined) delete table[key];
  else table[key] = value;
  return patchTomlDocument(text, document);
};

export const tomlConfigCodec: ConfigDocumentCodec = {
  format: "toml",
  parse: parseTomlDocument,
  setEntry: setTomlEntry,
  setEntryField: (text, section, key, field, value) => {
    const entry = readJsonPath(parseTomlDocument(text, "The config file"), [...section, key]);
    const { [field]: _previous, ...rest } = isJsonObject(entry) ? entry : {};
    return setTomlEntry(
      text,
      section,
      key,
      value === undefined ? rest : { ...rest, [field]: value },
    );
  },
  formatFields: formatTomlFields,
};
