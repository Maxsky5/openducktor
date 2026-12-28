import { basename, dirname, join } from "node:path";
import type {
  AgentAssetIssue,
  AgentAssetModelChoice,
  AgentAssetNativeText,
  AgentAssetOptions,
  RuntimeKind,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type {
  AgentAssetRecordContent,
  AgentAssetStore,
  AgentAssetStoreEntry,
  ResolvedAgentAssetDraft,
} from "../../ports/runtime-agent-asset-port";
import {
  type ModelDialect,
  readSkillInvocation,
  requireModelChoice,
  SKILL_INVOCATION_KEYS,
  type SettingFields,
  skillInvocationFields,
  skillInvocationIssues,
} from "./agent-asset-settings";
import {
  listAssetFolder,
  readAssetText,
  realAssetPath,
  removeAssetPath,
  writeAssetText,
} from "./asset-files";
import {
  commitFileEntry,
  definitionFields,
  issue,
  nativeIssues,
  nonBlank,
  staleEntry,
  parseOrFail,
  requireText,
  type StoreBase,
  storeId,
  targetKey,
} from "./asset-store-support";
import {
  CODEX_POLICY_OPTION_KEYS,
  optionChanges,
  optionKeysOf,
  optionPath,
  optionsInText,
  readOptions,
} from "./native-options";
import {
  formatYamlFields,
  type JsonObject,
  type MarkdownDocument,
  parseMarkdownDocument,
  parseYamlFields,
  renderMarkdownDocument,
  yamlFields,
} from "./native-documents";

type FileLayout = {
  /** The file of the entry in its folder, when each entry is a folder. */
  readonly folderFile?: string;
  keyOf(item: { name: string; isDirectory: boolean; isFile: boolean }): string | null;
  itemOf(key: string): string;
  fileOf(key: string): string;
};

const SKILL_FILE = "SKILL.md";

const foldersWith = (file: string): FileLayout => ({
  folderFile: file,
  keyOf: (item) => (item.isDirectory && !item.name.startsWith(".") ? item.name : null),
  itemOf: (key) => key,
  fileOf: (key) => join(key, file),
});

export const filesWith = (extension: string): FileLayout => ({
  keyOf: (item) =>
    item.isFile && item.name.endsWith(extension) ? item.name.slice(0, -extension.length) : null,
  itemOf: (key) => `${key}${extension}`,
  fileOf: (key) => `${key}${extension}`,
});

export type FileCodec<Document> = {
  readonly kind: "skill" | "subagent";
  readonly format: "yaml" | "toml";
  read(
    text: string,
    path: string,
  ): {
    document: Document;
    name: string | undefined;
    description: string | undefined;
    content: AgentAssetRecordContent;
    disabled: boolean;
  };
  validate(
    draft: ResolvedAgentAssetDraft,
    nativeText: string,
    model: AgentAssetModelChoice | null,
    options: AgentAssetOptions,
  ): ReadonlyArray<AgentAssetIssue>;
  render(
    current: { document: Document; text: string } | null,
    draft: ReturnType<typeof requireText>,
    nativeText: string,
    model: AgentAssetModelChoice | null,
    options: AgentAssetOptions,
  ): string;
};

type TextSettings = {
  readonly keys: ReadonlyArray<string>;
  content(
    fields: JsonObject,
    instructions: string,
    native: AgentAssetNativeText,
  ): AgentAssetRecordContent;
  fields(draft: ReturnType<typeof requireText>, model: AgentAssetModelChoice | null): SettingFields;
  issues(native: JsonObject, model: AgentAssetModelChoice | null): AgentAssetIssue[];
};

const skillSettings = (readers: ReadonlyArray<RuntimeKind>): TextSettings => ({
  keys: SKILL_INVOCATION_KEYS,
  content: (fields, instructions, native) => ({
    kind: "skill",
    instructions,
    invocation: readSkillInvocation(fields),
    native,
  }),
  fields: (draft) =>
    draft.kind === "skill" ? skillInvocationFields(draft.invocation, readers) : {},
  issues: (native) => skillInvocationIssues(native, readers),
});

export const subagentSettings = (dialect: ModelDialect): TextSettings => ({
  keys: dialect.keys,
  content: (fields, instructions, native) => ({
    kind: "subagent",
    instructions,
    model: dialect.read(fields),
    native,
  }),
  fields: (_draft, model) => dialect.write(requireModelChoice(model)),
  issues: (_native, model) => dialect.validate(requireModelChoice(model)),
});

export const ownedIssues = (
  parse: () => JsonObject,
  owned: ReadonlyArray<string>,
  settings: TextSettings,
  model: AgentAssetModelChoice | null,
  options: AgentAssetOptions,
): AgentAssetIssue[] => {
  const { fields, issues } = nativeIssues(parse, owned);
  if (fields === null || issues.length > 0) return issues;
  const twice = optionsInText(fields, options);
  if (twice.length > 0) {
    return [issue("nativeText", `Set ${twice.join(", ")} in the options, not in the text.`)];
  }
  return settings.issues(fields, model);
};

const markdownCodec = (input: {
  kind: FileCodec<MarkdownDocument>["kind"];
  common: ReadonlyArray<"name" | "description">;
  settings: TextSettings;
  parse: (text: string, label: string) => MarkdownDocument;
  readsOff: boolean;
  newEntryFields: SettingFields;
  /** The keys that the form edits as options. */
  optionKeys: ReadonlyArray<string>;
}): FileCodec<MarkdownDocument> => {
  const owned = [...input.common, ...input.settings.keys];
  return {
    kind: input.kind,
    format: "yaml",
    read: (text, path) => {
      const document = input.parse(text, path);
      const all = yamlFields(document.frontmatter);
      const fields = definitionFields(all);
      const options = readOptions(all, input.optionKeys);
      return {
        document,
        name: input.common.includes("name") ? fields.name : undefined,
        description: fields.description,
        content: input.settings.content(all, document.body, {
          format: "yaml",
          text: formatYamlFields(document.frontmatter, [
            ...owned.map((key) => [key]),
            ...Object.keys(options).map(optionPath),
          ]),
          options,
        }),
        disabled: input.readsOff && (fields.disable === true || fields.disabled === true),
      };
    },
    validate: (_draft, nativeText, model, options) =>
      ownedIssues(
        () => parseYamlFields(nativeText, "The native text"),
        owned,
        input.settings,
        model,
        options,
      ),
    render: (current, draft, nativeText, model, options) => {
      const native = parseYamlFields(nativeText, "The native text");
      const created = current
        ? []
        : Object.entries(input.newEntryFields).filter(
            ([key]) => !(key in native) && options[key] === undefined,
          );
      return renderMarkdownDocument({
        previous: current?.document.frontmatter ?? null,
        common: [
          ...input.common.map((key) => [key, draft[key]] as const),
          ...Object.entries(input.settings.fields(draft, model)),
          ...optionChanges(
            input.optionKeys,
            options,
            current ? yamlFields(current.document.frontmatter) : {},
            native,
          ),
          ...created,
        ],
        nativeText,
        label: "The native text",
        body: draft.instructions,
      });
    },
  };
};

export const createFileEntryStore = <Document>(
  input: StoreBase & {
    path: string;
    layout: FileLayout;
    codec: FileCodec<Document>;
    section?: string | undefined;
  },
): AgentAssetStore => {
  const { layout, codec } = input;
  const readEntry = (key: string) =>
    Effect.gen(function* () {
      const path = join(input.path, layout.fileOf(key));
      const file = yield* readAssetText(path);
      if (!file) return null;
      const read = yield* parseOrFail(`${codec.kind}.read`, path, () =>
        codec.read(file.text, path),
      );
      const entry: AgentAssetStoreEntry = {
        key,
        name: nonBlank(read.name) ?? key,
        description: read.description ?? null,
        path,
        revision: file.revision,
        invalidReason: null,
        content: read.content,
        disabledInEntry: read.disabled,
      };
      return { entry, current: { document: read.document, text: file.text } };
    });
  const targetPath = (previous: AgentAssetStoreEntry | null, name: string) =>
    join(input.path, layout.fileOf(targetKey(previous, name)));
  return {
    id: storeId(codec.kind, input.path, input.section),
    kind: codec.kind,
    level: input.level,
    source: input.source,
    path: input.path,
    readers: input.readers,
    root: input.root,
    nativeFormat: codec.format,
    list: () =>
      listAssetFolder(input.path).pipe(
        Effect.flatMap((items) =>
          Effect.forEach(
            items,
            (item) => {
              const key = layout.keyOf(item);
              return key === null ? Effect.succeed(null) : readEntry(key);
            },
            { concurrency: "unbounded" },
          ),
        ),
        Effect.map((reads) => reads.flatMap((read) => (read ? [read.entry] : []))),
      ),
    targetPath,
    validate: codec.validate,
    write: ({ previous, draft, nativeText, model, options, sourceFile }) =>
      Effect.gen(function* () {
        const text = requireText(draft);
        const current = previous ? yield* readEntry(previous.key) : null;
        if (previous && current?.entry.revision !== previous.revision) {
          return yield* staleEntry(previous.path);
        }
        const key = targetKey(previous, text.name);
        const path = targetPath(previous, text.name);
        const rendered = yield* parseOrFail(`${codec.kind}.write`, path, () =>
          codec.render(current?.current ?? null, text, nativeText, model, options),
        );
        yield* commitFileEntry({
          root: input.root,
          copy:
            !previous && sourceFile && layout.folderFile
              ? { from: dirname(sourceFile), to: join(input.path, key), skip: basename(sourceFile) }
              : null,
          move:
            previous && key !== previous.key
              ? {
                  from: join(input.path, layout.itemOf(previous.key)),
                  to: join(input.path, layout.itemOf(key)),
                }
              : null,
          write: writeAssetText({
            root: input.root,
            path,
            text: rendered,
            expectedRevision: previous?.revision ?? null,
          }),
        });
        return { path, key };
      }),
    remove: (entry) => removeAssetPath(join(input.path, layout.itemOf(entry.key)), input.root),
  };
};

export const createSkillFolderStore = (input: StoreBase & { path: string }): AgentAssetStore =>
  createFileEntryStore({
    ...input,
    layout: foldersWith(SKILL_FILE),
    codec: markdownCodec({
      kind: "skill",
      common: ["name", "description"],
      settings: skillSettings(input.readers),
      parse: parseMarkdownDocument,
      readsOff: false,
      newEntryFields: {},
      optionKeys: optionKeysOf(input.readers, "skill").filter(
        (key) => !CODEX_POLICY_OPTION_KEYS.includes(key),
      ),
    }),
  });

/** The real path of each skill file in the stores, because a skill folder can be a link. */
export const readSkillRealPaths = (stores: ReadonlyArray<AgentAssetStore>) =>
  Effect.forEach(
    stores,
    (store) =>
      listAssetFolder(store.path).pipe(
        Effect.map((items) =>
          items.flatMap((item) => (item.isDirectory ? [store.targetPath(null, item.name)] : [])),
        ),
      ),
    { concurrency: "unbounded" },
  ).pipe(
    Effect.flatMap((paths) =>
      Effect.forEach(
        paths.flat(),
        (path) => realAssetPath(path).pipe(Effect.map((real) => [path, real] as const)),
        { concurrency: "unbounded" },
      ),
    ),
    Effect.map((paths): ReadonlyMap<string, string> => new Map(paths)),
  );

export const createMarkdownAgentStore = (
  input: StoreBase & {
    path: string;
    nameFrom: "frontmatter" | "file";
    entryFile?: string | undefined;
    parse?: (text: string, label: string) => MarkdownDocument;
    model: ModelDialect;
    newEntryFields?: SettingFields;
  },
): AgentAssetStore => {
  const parse = input.parse ?? parseMarkdownDocument;
  return createFileEntryStore({
    ...input,
    layout: input.entryFile ? foldersWith(input.entryFile) : filesWith(".md"),
    section: input.entryFile,
    codec: markdownCodec({
      kind: "subagent",
      common: input.nameFrom === "frontmatter" ? ["name", "description"] : ["description"],
      settings: subagentSettings(input.model),
      parse,
      readsOff: true,
      newEntryFields: input.newEntryFields ?? {},
      optionKeys: optionKeysOf(input.readers, "subagent"),
    }),
  });
};
