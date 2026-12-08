import type {
  AgentAssetIssue,
  AgentAssetModelChoice,
  AgentAssetOptions,
  AgentAssetNativeText,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import type {
  AgentAssetRecordContent,
  AgentAssetStore,
  AgentAssetStoreEntry,
  ResolvedAgentAssetDraft,
} from "../../ports/runtime-agent-asset-port";
import { editAssetFile, hashText, readAssetText, readAssetTextOrFailure } from "./asset-files";
import {
  issue,
  nativeIssues,
  parseOrFail,
  type StoreBase,
  staleEntry,
  storeId,
  SUBSTITUTION,
} from "./asset-store-support";
import type { ConfigDocumentCodec } from "./config-document-codecs";
import {
  optionChanges,
  optionKeysOf,
  optionsInText,
  readOptions,
  withoutOptions,
} from "./native-options";
import {
  isJsonObject,
  type JsonObject,
  mergeNativeFields,
  type NativeValue,
  readJsonPath,
} from "./native-documents";

export type TableKind = "mcp_server" | "subagent";

export type TableEntryDialect<Kind extends TableKind> = {
  readonly kind: Kind;
  readonly commonKeys: ReadonlyArray<string>;
  readonly keptKeys: ReadonlyArray<string>;
  readonly off: { readonly key: string; readonly value: boolean } | null;
  read(
    entry: JsonObject,
    native: AgentAssetNativeText,
  ): {
    description: string | null;
    content: AgentAssetRecordContent;
  };
  readonly entrySchema: z.ZodType | null;
  write(
    draft: Extract<ResolvedAgentAssetDraft, { kind: Kind }>,
    previous: JsonObject,
    model: AgentAssetModelChoice | null,
  ): { readonly [key: string]: NativeValue | undefined };
  validate?(model: AgentAssetModelChoice | null, options: AgentAssetOptions): AgentAssetIssue[];
};

export type McpEntryDialect = TableEntryDialect<"mcp_server">;

export type McpEntryWriter = {
  put(input: {
    name: string;
    previousName: string | null;
    entry: JsonObject;
    previousEntry: JsonObject | null;
  }): Effect.Effect<void, HostError>;
  remove(name: string): Effect.Effect<void, HostError>;
};

const TABLE_LABELS = {
  mcp_server: { operation: "mcp", noun: "MCP server", article: "an" },
  subagent: { operation: "agents", noun: "subagent", article: "a" },
} satisfies Record<TableKind, { operation: string; noun: string; article: string }>;

export type ConfigTable<Kind extends TableKind> = {
  codec: ConfigDocumentCodec;
  dialect: TableEntryDialect<Kind>;
  writer?: McpEntryWriter | undefined;
  isEntry?: (key: string, value: JsonObject) => boolean;
  sectionApplies?: (section: JsonObject) => boolean;
};

export const createConfigTableStore = <Kind extends TableKind>(
  input: StoreBase & ConfigTable<Kind> & { file: string; section: ReadonlyArray<string> },
): AgentAssetStore => {
  const { dialect } = input;
  const { off } = dialect;
  const { operation, noun, article } = TABLE_LABELS[dialect.kind];
  const sectionKey = input.section.join(".");
  const id = storeId(dialect.kind, input.file, sectionKey);
  const tableOf = (text: string) =>
    parseOrFail(`${operation}.read`, input.file, () => input.codec.parse(text, input.file)).pipe(
      Effect.map((document) => {
        const table = readJsonPath(document, input.section);
        const applies = !isJsonObject(table) || (input.sectionApplies?.(table) ?? true);
        return { applies, table: applies && isJsonObject(table) ? table : {} };
      }),
    );
  const readTable = () =>
    Effect.gen(function* () {
      const { file } = input.codec.unreadableIsReadOnly
        ? yield* readAssetTextOrFailure(input.file)
        : { file: yield* readAssetText(input.file) };
      const parsed = yield* Effect.result(tableOf(file?.text ?? ""));
      if (parsed._tag === "Success") return parsed.success.table;
      if (input.codec.unreadableIsReadOnly) return {};
      return yield* Effect.fail(parsed.failure);
    });
  const invalidReason = (value: JsonObject) => {
    if (!dialect.entrySchema || SUBSTITUTION.test(JSON.stringify(value))) return null;
    const typed = dialect.entrySchema.safeParse(value);
    const first = typed.success ? null : typed.error.issues[0];
    return first ? `${first.path.join(".") || "The entry"}: ${first.message}.` : null;
  };
  const optionKeys = optionKeysOf(input.readers, dialect.kind);
  const toEntry = (key: string, value: JsonObject): AgentAssetStoreEntry => {
    const options = readOptions(value, optionKeys);
    const native = withoutOptions(
      Object.fromEntries(
        Object.entries(value).filter(
          ([field]) => !dialect.commonKeys.includes(field) && !dialect.keptKeys.includes(field),
        ),
      ),
      options,
    );
    const read = dialect.read(value, {
      format: input.codec.format,
      text: input.codec.formatFields(native),
      options,
    });
    return {
      key,
      name: key,
      description: read.description,
      path: input.file,
      revision: hashText(`${key}\u0000${JSON.stringify(value)}`),
      content: read.content,
      disabledInEntry: off !== null && value[off.key] === off.value,
      invalidReason: invalidReason(value),
      rawEntry: value,
    };
  };
  const currentEntry = (text: string, entry: AgentAssetStoreEntry) =>
    Effect.gen(function* () {
      const current = (yield* tableOf(text)).table[entry.key];
      if (!isJsonObject(current) || toEntry(entry.key, current).revision !== entry.revision) {
        return yield* staleEntry(`${input.file} (${entry.key})`);
      }
      return current;
    });
  const isDraftOfKind = (
    draft: ResolvedAgentAssetDraft,
  ): draft is Extract<ResolvedAgentAssetDraft, { kind: Kind }> => draft.kind === dialect.kind;
  return {
    id,
    kind: dialect.kind,
    level: input.level,
    source: input.source,
    path: input.file,
    readers: input.readers,
    root: input.root,
    nativeFormat: input.codec.format,
    list: () =>
      readTable().pipe(
        Effect.map((table) =>
          Object.entries(table).flatMap(([key, value]) =>
            isJsonObject(value) && (input.isEntry?.(key, value) ?? true)
              ? [toEntry(key, value)]
              : [],
          ),
        ),
      ),
    targetPath: () => input.file,
    validate: (draft, nativeText, model, options) => {
      const native = nativeIssues(
        () => input.codec.parse(nativeText, "The native text"),
        dialect.commonKeys,
      );
      const issues = [...native.issues, ...(dialect.validate?.(model, options) ?? [])];
      if (native.fields === null || issues.length > 0) return issues;
      const twice = optionsInText(native.fields, options);
      if (twice.length > 0) {
        return [issue("nativeText", `Set ${twice.join(", ")} in the options, not in the text.`)];
      }
      const kept = Object.keys(native.fields).filter((key) => dialect.keptKeys.includes(key));
      if (kept.length > 0) {
        return [
          issue(
            "nativeText",
            `OpenDucktor keeps ${kept.join(", ")} as it is. Remove it from the native text.`,
          ),
        ];
      }
      if (!isDraftOfKind(draft)) return [];
      // The runtime drops an entry that breaks its rules, so a save must not write one.
      const reason = invalidReason(
        mergeNativeFields({
          previous: {},
          common: {
            ...dialect.write(draft, {}, model),
            ...Object.fromEntries(optionChanges(optionKeys, options, {}, native.fields)),
          },
          native: native.fields,
          kept: dialect.keptKeys,
        }),
      );
      return reason ? [issue("nativeText", reason)] : [];
    },
    write: ({ previous, draft, nativeText, model, options }) => {
      const { name } = draft;
      if (!isDraftOfKind(draft)) throw new Error(`Expected ${article} ${noun} draft.`);
      const result = { path: input.file, key: name };
      const entryOf = (text: string) =>
        Effect.gen(function* () {
          const { table, applies } = yield* tableOf(text);
          if (!applies) {
            return yield* new HostValidationError({
              field: "runtimes",
              message: `${input.file} holds another definition at ${sectionKey}, so OpenDucktor cannot add a server there. Rename that definition first.`,
            });
          }
          const current = previous ? yield* currentEntry(text, previous) : {};
          if ((!previous || previous.key !== name) && table[name] !== undefined) {
            return yield* new HostValidationError({
              field: "name",
              message: `${input.file} already has ${article} ${noun} named ${name}. Choose another name.`,
            });
          }
          const native = yield* parseOrFail(`${operation}.write`, input.file, () =>
            input.codec.parse(nativeText, "The native text"),
          );
          return mergeNativeFields({
            previous: current,
            common: {
              ...dialect.write(draft, current, model),
              ...Object.fromEntries(optionChanges(optionKeys, options, current, native)),
            },
            native,
            kept: dialect.keptKeys,
          });
        });
      const { writer } = input;
      if (writer) {
        return readAssetText(input.file).pipe(
          Effect.flatMap((file) =>
            Effect.all({
              entry: entryOf(file?.text ?? ""),
              previousEntry: previous
                ? currentEntry(file?.text ?? "", previous)
                : Effect.succeed(null),
            }),
          ),
          Effect.flatMap(({ entry, previousEntry }) =>
            writer.put({ name, previousName: previous?.key ?? null, entry, previousEntry }),
          ),
          Effect.as(result),
        );
      }
      return editAssetFile(input.file, input.root, (text) =>
        entryOf(text).pipe(
          Effect.flatMap((entry) =>
            parseOrFail(`${operation}.write`, input.file, () => {
              const kept =
                previous && previous.key !== name
                  ? input.codec.setEntry(text, input.section, previous.key, undefined)
                  : text;
              return input.codec.setEntry(kept, input.section, name, entry);
            }),
          ),
        ),
      ).pipe(Effect.as(result));
    },
    remove: (entry) => {
      if (input.writer) return input.writer.remove(entry.key).pipe(Effect.asVoid);
      return editAssetFile(input.file, input.root, (text) =>
        currentEntry(text, entry).pipe(
          Effect.flatMap(() =>
            parseOrFail(`${operation}.remove`, input.file, () =>
              input.codec.setEntry(text, input.section, entry.key, undefined),
            ),
          ),
        ),
      ).pipe(Effect.asVoid);
    },
    ...(off && {
      setEnabled: (entry: AgentAssetStoreEntry, enabled: boolean) =>
        editAssetFile(input.file, input.root, (text) =>
          Effect.gen(function* () {
            if (!isJsonObject((yield* tableOf(text)).table[entry.key])) {
              return yield* new HostValidationError({
                field: "definition",
                message: `${input.file} no longer has the ${noun} ${entry.key}. Reload the agent assets.`,
              });
            }
            return yield* parseOrFail(`${operation}.write`, input.file, () =>
              input.codec.setEntryField(
                text,
                input.section,
                entry.key,
                off.key,
                enabled ? undefined : off.value,
              ),
            );
          }),
        ),
    }),
  };
};
