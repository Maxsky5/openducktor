import {
  AGENT_ASSET_RUNTIME_KINDS,
  type AgentAssetIssue,
  type AgentAssetModelChoice,
  type AgentAssetOptions,
  type AgentAssetSaveFile,
  type AgentAssetSaveInput,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeKind,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { type HostError, errorMessage } from "../../effect/host-errors";
import type {
  AgentAssetRecord,
  AgentAssetRoots,
  AgentAssetStore,
  AgentAssetStoreEntry,
  ResolvedAgentAssetDraft,
  RuntimeAgentAssetPort,
} from "../../ports/runtime-agent-asset-port";
import { validateAgentAssetDraft } from "./agent-asset-drafts";
import { resolveCopySecrets } from "./agent-asset-secrets";

export const GONE_DEFINITION =
  "This definition changed outside OpenDucktor after the page loaded it. Reload the agent assets.";

type WriteTarget = {
  readonly store: AgentAssetStore;
  readonly previous: AgentAssetStoreEntry | null;
  /** The copies that the write updates, one for each runtime of the file. */
  readonly copies: ReadonlyArray<{
    readonly runtimeKind: RuntimeKind;
    readonly record: AgentAssetRecord;
  }>;
  readonly runtimeKinds: ReadonlyArray<RuntimeKind>;
  readonly nativeText: string;
  readonly options: AgentAssetOptions;
  readonly model: AgentAssetModelChoice | null;
};

type PlannedWrite = WriteTarget & {
  readonly draft: ResolvedAgentAssetDraft;
  /** The file of the source skill, for a new skill copy. */
  readonly sourceFile: string | null;
};

export type SavePlan =
  | { readonly status: "rejected"; readonly issues: ReadonlyArray<AgentAssetIssue> }
  | {
      readonly status: "ready";
      readonly roots: AgentAssetRoots;
      readonly writes: ReadonlyArray<PlannedWrite>;
    };

export type SavePlanDependencies = {
  resolveRoots(scope: AgentAssetSaveInput): Effect.Effect<AgentAssetRoots, HostError>;
  runtimeAssets(
    runtimeKind: RuntimeKind,
    roots: AgentAssetRoots,
  ): Effect.Effect<RuntimeAgentAssetPort, HostError>;
  listRecords(
    assets: RuntimeAgentAssetPort,
    roots: AgentAssetRoots,
    options: { filesOnly: boolean },
  ): Effect.Effect<ReadonlyArray<AgentAssetRecord>, HostError>;
};

const runtimeLabel = (runtimeKind: RuntimeKind) => RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label;
const labels = (runtimeKinds: ReadonlyArray<RuntimeKind>) =>
  runtimeKinds.map(runtimeLabel).join(", ");

const issue = (
  runtimeKind: RuntimeKind | null,
  field: AgentAssetIssue["field"],
  message: string,
): AgentAssetIssue => ({ runtimeKind, field, message });

/** The adapters and the file definitions of each runtime, with the runtimes that failed to load. */
type Runtimes = {
  readonly adapters: ReadonlyMap<RuntimeKind, RuntimeAgentAssetPort>;
  readonly records: ReadonlyMap<RuntimeKind, ReadonlyArray<AgentAssetRecord>>;
  readonly issues: ReadonlyArray<AgentAssetIssue>;
};

const loadRuntimes = (
  deps: SavePlanDependencies,
  roots: AgentAssetRoots,
  saved: ReadonlyArray<RuntimeKind>,
): Effect.Effect<Runtimes, HostError> =>
  Effect.gen(function* () {
    const loads = yield* Effect.forEach(
      AGENT_ASSET_RUNTIME_KINDS,
      (runtimeKind) =>
        Effect.gen(function* () {
          const assets = yield* deps.runtimeAssets(runtimeKind, roots);
          return { assets, list: yield* deps.listRecords(assets, roots, { filesOnly: true }) };
        }).pipe(
          Effect.result,
          Effect.map((loaded) => ({ runtimeKind, loaded })),
        ),
      { concurrency: "unbounded" },
    );
    const adapters = new Map<RuntimeKind, RuntimeAgentAssetPort>();
    const records = new Map<RuntimeKind, ReadonlyArray<AgentAssetRecord>>();
    const issues: AgentAssetIssue[] = [];
    for (const { runtimeKind, loaded } of loads) {
      if (loaded._tag === "Success") {
        adapters.set(runtimeKind, loaded.success.assets);
        records.set(runtimeKind, loaded.success.list);
      } else if (saved.includes(runtimeKind)) {
        issues.push(issue(runtimeKind, "runtimes", errorMessage(loaded.failure)));
      }
    }
    return { adapters, records, issues };
  });

type Context = Runtimes & {
  readonly input: AgentAssetSaveInput;
  readonly roots: AgentAssetRoots;
  /** True when the runtime has a definition of this kind and name at this level. */
  readonly hasCopy: (runtimeKind: RuntimeKind) => boolean;
};

const recordOf = (context: Context, ref: { runtimeKind: RuntimeKind; id: string }) =>
  context.records.get(ref.runtimeKind)?.find((record) => record.id === ref.id);

/**
 * The name issues: the rule of each runtime that gets a new or renamed copy, or else the general
 * rule of the draft. A copy that keeps its name needs no check.
 */
const nameIssues = (context: Context, draftIssues: ReadonlyArray<AgentAssetIssue>) => {
  const { input } = context;
  const runtimeIssues = input.files.flatMap((file) => {
    const kept = "update" in file.target && recordOf(context, file.target.update)?.name;
    if (kept === input.draft.name) return [];
    return file.runtimes.flatMap((runtimeKind) => {
      const rule = context.adapters
        .get(runtimeKind)
        ?.validateName(input.draft.kind, input.draft.name);
      return rule ? [issue(runtimeKind, "name", rule)] : [];
    });
  });
  const general = draftIssues.filter((item) => item.field === "name");
  return runtimeIssues.length > 0 ? runtimeIssues : general;
};

type FilePlan = { readonly write: WriteTarget | null; readonly issues: AgentAssetIssue[] };

const refused = (...issues: AgentAssetIssue[]): FilePlan => ({ write: null, issues });

type UpdateRef = Extract<AgentAssetSaveFile["target"], { update: unknown }>["update"];

/** The write that updates the file of an existing copy, for every runtime of the file. */
const planUpdate = (context: Context, file: AgentAssetSaveFile, ref: UpdateRef): FilePlan => {
  const { input } = context;
  const record = recordOf(context, ref);
  if (!record || record.revision !== ref.revision) {
    return refused(issue(ref.runtimeKind, "runtimes", GONE_DEFINITION));
  }
  if (record.origin !== "file" || !record.actions.edit || record.kind !== input.draft.kind) {
    return refused(issue(ref.runtimeKind, "runtimes", "This definition is read-only."));
  }
  const { store, entry } = record;
  if (record.level !== input.level) {
    return refused(
      issue(ref.runtimeKind, "runtimes", "An edit keeps the level of the definition."),
    );
  }
  const copies = file.runtimes.map((runtimeKind) => ({
    runtimeKind,
    record: context.records
      .get(runtimeKind)
      ?.find(
        (item) =>
          item.origin === "file" && item.store.id === store.id && item.entry.key === entry.key,
      ),
  }));
  const strangers = copies.filter((copy) => !copy.record).map((copy) => copy.runtimeKind);
  if (strangers.length > 0) {
    return refused(
      issue(strangers[0] ?? null, "runtimes", `${labels(strangers)} cannot read this file.`),
    );
  }
  const clash =
    record.name !== input.draft.name &&
    store.readers.some((runtimeKind) =>
      (context.records.get(runtimeKind) ?? []).some(
        (other) =>
          other.id !== record.id &&
          other.kind === input.draft.kind &&
          other.name === input.draft.name &&
          other.level === input.level,
      ),
    );
  if (clash) {
    return refused(
      issue(
        ref.runtimeKind,
        "name",
        `${labels(file.runtimes)} already has ${input.draft.name} at this level. Choose another name.`,
      ),
    );
  }
  return {
    write: {
      store,
      previous: entry,
      copies: copies.flatMap(({ runtimeKind, record: copy }) =>
        copy ? [{ runtimeKind, record: copy }] : [],
      ),
      runtimeKinds: file.runtimes,
      nativeText: file.nativeText,
      options: file.options,
      model: file.model,
    },
    issues: [],
  };
};

/** The write that creates a file at a creatable location that every runtime of the file reads. */
const planCreate = (
  context: Context,
  file: AgentAssetSaveFile,
  location: string,
  stores: ReadonlyArray<AgentAssetStore>,
): FilePlan => {
  const { input } = context;
  const store = stores.find(
    (candidate) =>
      candidate.id === location &&
      candidate.kind === input.draft.kind &&
      candidate.level === input.level,
  );
  if (!store) {
    return refused(
      issue(
        file.runtimes[0] ?? null,
        "runtimes",
        "This location changed after the page loaded it. Reload the page.",
      ),
    );
  }
  const outside = file.runtimes.filter((runtimeKind) => !store.readers.includes(runtimeKind));
  if (outside.length > 0) {
    return refused(
      issue(outside[0] ?? null, "runtimes", `${labels(outside)} cannot read this file.`),
    );
  }
  return {
    write: {
      store,
      previous: null,
      copies: [],
      runtimeKinds: file.runtimes,
      nativeText: file.nativeText,
      options: file.options,
      model: file.model,
    },
    issues: [],
  };
};

const planFile = (
  context: Context,
  file: AgentAssetSaveFile,
): Effect.Effect<FilePlan, HostError> => {
  if ("update" in file.target) {
    return Effect.succeed(planUpdate(context, file, file.target.update));
  }
  const first = file.runtimes[0];
  const assets = first ? context.adapters.get(first) : undefined;
  if (!assets) return Effect.succeed(refused());
  const { location } = file.target;
  return assets
    .stores(context.roots)
    .pipe(Effect.map((stores) => planCreate(context, file, location, stores)));
};

/**
 * A new file must give no runtime a second copy: none of its readers may have a copy already, or
 * read another new file of the save.
 */
const createConflicts = (context: Context, writes: ReadonlyArray<WriteTarget>) => {
  const creates = writes.filter((write) => write.previous === null);
  return creates.flatMap((write) => {
    const taken = write.store.readers.filter(
      (runtimeKind) =>
        context.hasCopy(runtimeKind) ||
        creates.some((other) => other !== write && other.store.readers.includes(runtimeKind)),
    );
    return taken.length > 0
      ? [
          issue(
            taken[0] ?? null,
            "runtimes",
            `This file would give ${labels(taken)} a second ${context.input.draft.name}. Edit the existing copy instead.`,
          ),
        ]
      : [];
  });
};

/** The issues of the scope and of the runtime list. */
const scopeIssues = (
  input: AgentAssetSaveInput,
  roots: AgentAssetRoots,
  saved: ReadonlyArray<RuntimeKind>,
) => [
  ...(input.level === "repository" && !roots.repoRoot
    ? [issue(null, "runtimes", "Open a workspace to save a repository-level asset.")]
    : []),
  ...(new Set(saved).size !== saved.length
    ? [issue(null, "runtimes", "Select each runtime once.")]
    : []),
];

/**
 * The draft of each write, with the kept secret values of its copy or of the source copy. A new
 * skill copy also gets the file of the source copy, so it can take the other files of its folder.
 */
const resolveWrites = (context: Context, writes: ReadonlyArray<WriteTarget>) => {
  const { input } = context;
  const sourceRef =
    input.sourceCopy ??
    input.files.flatMap((file) => ("update" in file.target ? [file.target.update] : []))[0];
  const sourceRecord = sourceRef ? recordOf(context, sourceRef) : undefined;
  const source = sourceRecord?.content;
  const sourceFile = input.draft.kind === "skill" ? (sourceRecord?.path ?? null) : null;
  const issues: AgentAssetIssue[] = [];
  const planned = writes.flatMap((write): PlannedWrite[] => {
    const draft = resolveCopySecrets(
      input.draft,
      { updated: write.previous?.content, edited: source },
      (field, message) => issues.push(issue(null, field, message)),
    );
    return draft ? [{ ...write, draft, sourceFile: write.previous ? null : sourceFile }] : [];
  });
  return { planned, issues };
};

const unique = (issues: ReadonlyArray<AgentAssetIssue>) =>
  issues.filter(
    (item, index) =>
      issues.findIndex(
        (other) =>
          other.runtimeKind === item.runtimeKind &&
          other.field === item.field &&
          other.message === item.message,
      ) === index,
  );

export const planAgentAssetSave = (
  deps: SavePlanDependencies,
  input: AgentAssetSaveInput,
): Effect.Effect<SavePlan, HostError> =>
  Effect.gen(function* () {
    const roots = yield* deps.resolveRoots(input);
    const saved = input.files.flatMap((file) => file.runtimes);
    const runtimes = yield* loadRuntimes(deps, roots, saved);
    const context: Context = {
      ...runtimes,
      input,
      roots,
      hasCopy: (runtimeKind) =>
        (runtimes.records.get(runtimeKind) ?? []).some(
          (record) =>
            record.kind === input.draft.kind &&
            record.name === input.draft.name &&
            record.level === input.level,
        ),
    };
    const draftIssues = validateAgentAssetDraft(input.draft);
    const files = yield* Effect.forEach(input.files, (file) => planFile(context, file));
    const writes = files.flatMap((file) => (file.write ? [file.write] : []));
    const resolved = resolveWrites(context, writes);
    const storeIssues = resolved.planned.flatMap((write) =>
      write.store
        .validate(write.draft, write.nativeText, write.model, write.options)
        .map((item) => ({
          ...item,
          runtimeKind: item.runtimeKind ?? write.runtimeKinds[0] ?? null,
        })),
    );
    const issues = unique([
      ...scopeIssues(input, roots, saved),
      ...draftIssues.filter((item) => item.field !== "name"),
      ...nameIssues(context, draftIssues),
      ...runtimes.issues,
      ...files.flatMap((file) => file.issues),
      ...createConflicts(context, writes),
      ...resolved.issues,
      ...storeIssues,
    ]);
    return issues.length > 0
      ? { status: "rejected", issues }
      : { status: "ready", roots, writes: resolved.planned };
  });
