import {
  type AgentAssetKind,
  type AgentAssetNativeFields,
  type AgentAssetLevel,
  type AgentAssetSource,
  isManagedOdtMcpServerName,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeKind,
  type RuntimeMcpConnection,
  type SessionMcpSettingsAction,
} from "@openducktor/contracts";
import type { AgentSessionMcpDefinition } from "@openducktor/core";
import { Effect } from "effect";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import type {
  AgentAssetMcpSignInStart,
  AgentAssetRecord,
  AgentAssetRoots,
  AgentAssetStore,
  AgentAssetStoreEntry,
  RuntimeAgentAssetPort,
  SessionMcpServerEntry,
} from "../../ports/runtime-agent-asset-port";
import {
  type AgentAssetLocations,
  loadAgentAssetLocations,
  resolveRuntimeAssetHomes,
  type RuntimeAssetHomes,
  type StoreCandidate,
  storesOf,
} from "./agent-asset-locations";
import type { ReadEnvironment } from "../../ports/user-environment-port";
import { entryId, targetKey } from "./asset-store-support";

export type RuntimeAssetState = {
  readonly enabled: boolean;
  readonly stateReason: string | null;
  readonly toggle: boolean;
  readonly toggleReason: string | null;
};

export type RuntimeAssetContext<Settings> = {
  readonly roots: AgentAssetRoots;
  readonly homes: RuntimeAssetHomes;
  readonly locations: AgentAssetLocations;
  readonly settings: Settings;
};

type CatalogOption = {
  readonly catalog: boolean;
  readonly sessionMcp?: boolean;
};

export type SessionMcpOverrideDecision = {
  readonly lockedReason: string | null;
  readonly settingsAction: SessionMcpSettingsAction | null;
  readonly definition: AgentSessionMcpDefinition | null;
};

/** The own locations of a runtime, and what the runtime found while it looked for them. */
type RuntimeAssetLocated<Found> = {
  readonly stores: ReadonlyArray<StoreCandidate>;
  readonly found: Found;
};

export type RuntimeAssetBehavior<Settings, Found = null> = {
  readonly runtimeKind: RuntimeKind;
  /**
   * The locations that only this runtime reads, such as its subagent folders and MCP tables. The
   * shared skill folders are not in it.
   */
  locate(
    roots: AgentAssetRoots,
    homes: RuntimeAssetHomes,
  ): Effect.Effect<RuntimeAssetLocated<Found>, HostError>;
  readSettings(
    context: Omit<RuntimeAssetContext<Settings>, "settings"> & { readonly found: Found },
    options: CatalogOption,
  ): Effect.Effect<Settings, HostError>;
  state(
    context: RuntimeAssetContext<Settings>,
    store: AgentAssetStore,
    entry: AgentAssetStoreEntry,
    base: RuntimeAssetState,
  ): RuntimeAssetState | null;
  rank(
    context: RuntimeAssetContext<Settings>,
    record: AgentAssetRecord,
    storeOrder: number | null,
  ): number | null;
  extras(
    context: RuntimeAssetContext<Settings>,
    fileRecords: ReadonlyArray<AgentAssetRecord>,
    options: CatalogOption,
  ): Effect.Effect<ReadonlyArray<AgentAssetRecord>, HostError>;
  setEnabled?(
    context: RuntimeAssetContext<Settings>,
    record: AgentAssetRecord,
    enabled: boolean,
  ): Effect.Effect<void, HostError>;
  sessionOverride?(
    context: RuntimeAssetContext<Settings>,
    record: AgentAssetRecord,
    activeServers: ReadonlyArray<AgentAssetRecord>,
  ): SessionMcpOverrideDecision;
  readonly sessionMcpNote?: string | null;
  mcpConnections(
    roots: AgentAssetRoots,
    context: Effect.Effect<RuntimeAssetContext<Settings>, HostError>,
  ): Effect.Effect<ReadonlyArray<RuntimeMcpConnection>, HostError>;
  startMcpSignIn(
    roots: AgentAssetRoots,
    serverName: string,
  ): Effect.Effect<AgentAssetMcpSignInStart, HostError>;
  readonly nameRules: NameRules;
  /** The native fields of each kind that the runtime reads, for the editor. */
  readonly nativeFields: AgentAssetNativeFields;
  assetsChanged?(kind: AgentAssetKind): void;
};

export type NameRule = { readonly pattern: RegExp; readonly rule: string };
type NameRules = Readonly<Record<AgentAssetKind, NameRule>>;

export const ANY_CASE: NameRule = {
  pattern: /^[A-Za-z0-9_-]+$/,
  rule: "use letters, digits, hyphens, and underscores",
};
export const LOWER_CASE: NameRule = {
  pattern: /^[a-z0-9][a-z0-9-]{0,63}$/,
  rule: "use lowercase letters, digits, and hyphens, up to 64 characters",
};

const KIND_LABELS = {
  mcp_server: "MCP server",
  subagent: "Subagent",
  skill: "Skill",
} satisfies Record<AgentAssetKind, string>;

const ENTRY_TOGGLE = { stateReason: null, toggle: true, toggleReason: null } as const;

export const NO_RUNTIME_TOGGLE = "This runtime has no setting to turn off this definition.";

const NO_TOGGLE = {
  enabled: true,
  stateReason: null,
  toggle: false,
  toggleReason: NO_RUNTIME_TOGGLE,
} as const;

export const createRuntimeAgentAssetAdapter = <Settings, Found>(input: {
  behavior: RuntimeAssetBehavior<Settings, Found>;
  readEnv: ReadEnvironment;
}): RuntimeAgentAssetPort => {
  const { behavior } = input;
  const loadLocations = (roots: AgentAssetRoots, includeSkillFolders = true) =>
    Effect.gen(function* () {
      const homes = resolveRuntimeAssetHomes(roots.homeDir, yield* input.readEnv);
      const own = yield* behavior.locate(roots, homes);
      const locations = yield* loadAgentAssetLocations({
        runtimeKind: behavior.runtimeKind,
        roots,
        homes,
        own: own.stores,
        includeSkillFolders,
      });
      return { homes, locations, found: own.found };
    });
  const context = (roots: AgentAssetRoots, options: CatalogOption = { catalog: false }) =>
    Effect.gen(function* () {
      const { homes, locations, found } = yield* loadLocations(roots, !options.sessionMcp);
      const settings = yield* behavior.readSettings({ roots, homes, locations, found }, options);
      return { roots, homes, locations, settings } satisfies RuntimeAssetContext<Settings>;
    });

  const readFileRecords = (current: RuntimeAssetContext<Settings>, kind?: AgentAssetKind) =>
    Effect.gen(function* () {
      const records: AgentAssetRecord[] = [];
      const lists = yield* Effect.forEach(
        storesOf(current.locations, behavior.runtimeKind, kind),
        (store) => store.list().pipe(Effect.map((entries) => ({ store, entries }))),
        { concurrency: "unbounded" },
      );
      for (const { store, entries } of lists) {
        for (const entry of entries) {
          const base = store.setEnabled
            ? { ...ENTRY_TOGGLE, enabled: !entry.disabledInEntry }
            : NO_TOGGLE;
          const state = behavior.state(current, store, entry, base);
          if (state === null) continue;
          records.push({
            origin: "file",
            id: entryId(store, entry.key),
            kind: store.kind,
            name: entry.name,
            description: entry.description,
            level: store.level,
            source: store.source,
            sourceLabel: null,
            path: entry.path,
            readers: [...store.readers],
            active: false,
            enabled: state.enabled,
            stateReason: state.stateReason,
            actions: {
              edit: true,
              delete: true,
              toggle: state.toggle,
              toggleReason: state.toggleReason,
            },
            revision: entry.revision,
            content: entry.content,
            store,
            entry,
          });
        }
      }
      return records;
    });

  const loadActiveRecords = (
    roots: AgentAssetRoots,
    readOptions: CatalogOption,
    kind?: AgentAssetKind,
  ) =>
    Effect.gen(function* () {
      const current = yield* context(roots, readOptions);
      const files = yield* readFileRecords(current, kind);
      const extras = yield* behavior.extras(current, files, readOptions);
      const order = storesOf(current.locations, behavior.runtimeKind, kind).map(
        (store) => store.id,
      );
      const records = markActive([...files, ...extras], (record) =>
        behavior.rank(
          current,
          record,
          record.origin === "file" ? order.indexOf(record.store.id) : record.loadOrder,
        ),
      );
      return { current, records };
    });

  return {
    runtimeKind: behavior.runtimeKind,
    list: (roots, options) =>
      loadActiveRecords(roots, { catalog: !options?.filesOnly }).pipe(
        Effect.map(({ records }) => records),
      ),
    stores: (roots) =>
      loadLocations(roots).pipe(
        Effect.map(({ locations }) => storesOf(locations, behavior.runtimeKind)),
      ),
    nativeFields: behavior.nativeFields,
    validateName: (kind, name) => {
      const { pattern, rule } = behavior.nameRules[kind];
      return pattern.test(name) ? null : `${KIND_LABELS[kind]} names ${rule}.`;
    },
    assetsChanged: (kind) => behavior.assetsChanged?.(kind),
    keepOffState: (roots, record, name, write) => {
      const { setEnabled } = behavior;
      // An off state in the entry moves with the file.
      if (record.origin !== "file" || record.store.setEnabled) return write;
      if (record.enabled || !record.actions.toggle || !setEnabled) return write;
      const { store, entry } = record;
      const renamed: AgentAssetRecord = {
        ...record,
        name,
        path: store.targetPath(entry, name),
        entry: { ...entry, key: targetKey(entry, name), name },
      };
      return Effect.gen(function* () {
        const current = yield* context(roots);
        // The setting turns off every copy with the name, so another copy keeps it.
        const others = yield* readFileRecords(current);
        const shared = others.some(
          (other) =>
            other.id !== record.id && other.kind === record.kind && other.name === record.name,
        );
        if (!shared) yield* setEnabled(current, record, true);
        const result = yield* Effect.exit(write);
        yield* setEnabled(current, result._tag === "Success" ? renamed : record, false);
        return yield* result;
      });
    },
    setEnabled: (roots, record, enabled) => {
      if (record.actions.toggle) {
        if (record.origin === "file" && record.store.setEnabled) {
          return record.store.setEnabled(record.entry, enabled);
        }
        const { setEnabled } = behavior;
        if (setEnabled) {
          return context(roots).pipe(
            Effect.flatMap((current) => setEnabled(current, record, enabled)),
          );
        }
      }
      return Effect.fail(
        new HostValidationError({
          field: "definition",
          message: record.actions.toggleReason ?? NO_RUNTIME_TOGGLE,
        }),
      );
    },
    mcpConnections: (roots) => behavior.mcpConnections(roots, context(roots)),
    sessionMcpServers: ({ roots, sessionDirectory, catalog }) =>
      Effect.gen(function* () {
        const effectiveRoots: AgentAssetRoots = { ...roots, sessionDirectory };
        const { current, records: all } = yield* loadActiveRecords(
          effectiveRoots,
          { catalog, sessionMcp: true },
          "mcp_server",
        );
        const mcpRecords = all.filter(
          (record) => record.kind === "mcp_server" && !isManagedOdtMcpServerName(record.name),
        );
        const byName = new Map<string, AgentAssetRecord>();
        for (const record of mcpRecords) {
          if (record.active) byName.set(record.name, record);
        }
        // Keep unrepresented names (for example untrusted repo-only or invalid config entries) so
        // the session UI lists them once as locked rows instead of hiding them.
        for (const record of mcpRecords) {
          if (!byName.has(record.name)) byName.set(record.name, record);
        }
        const selected = [...byName.values()].sort((left, right) =>
          left.name.localeCompare(right.name),
        );
        const runtimeLabel = RUNTIME_DESCRIPTORS_BY_KIND[behavior.runtimeKind].label;
        const servers: SessionMcpServerEntry[] = selected.map((record) => {
          const decision: SessionMcpOverrideDecision = behavior.sessionOverride
            ? behavior.sessionOverride(current, record, selected)
            : {
                lockedReason: `${runtimeLabel} does not support per-session MCP changes.`,
                settingsAction: null,
                definition: null,
              };
          return {
            option: {
              name: record.name,
              defaultEnabled: record.enabled,
              lockedReason: decision.lockedReason,
              settingsAction: decision.settingsAction,
            },
            definition: decision.definition,
          };
        });
        return {
          servers,
          note: behavior.sessionMcpNote ?? null,
        };
      }),
    startMcpSignIn: behavior.startMcpSignIn,
  };
};

const markActive = (
  records: ReadonlyArray<AgentAssetRecord>,
  rank: (record: AgentAssetRecord) => number | null,
): AgentAssetRecord[] => {
  const winners = new Map<string, { record: AgentAssetRecord; rank: number }>();
  for (const record of records) {
    const value = rank(record);
    if (value === null) continue;
    const key = `${record.kind}\u0000${record.name}`;
    const current = winners.get(key);
    if (!current || value > current.rank) winners.set(key, { record, rank: value });
  }
  const active = new Set([...winners.values()].map((winner) => winner.record));
  return records.map((record) => ({ ...record, active: active.has(record) }));
};

export const apiRecord = (input: {
  runtimeKind: RuntimeKind;
  kind: AgentAssetKind;
  name: string;
  description: string | null;
  source: AgentAssetSource;
  sourceLabel: string | null;
  path: string | null;
  enabled: boolean;
  stateReason?: string | null;
  toggleReason: string | null;
  level: AgentAssetLevel | null;
  sourceKey?: string;
  loadOrder?: number;
}): AgentAssetRecord => ({
  origin: "api",
  id: `${input.runtimeKind}:${input.source}:${input.kind}:${input.sourceKey ?? input.sourceLabel ?? ""}:${input.name}`,
  kind: input.kind,
  name: input.name,
  description: input.description,
  level: input.level,
  source: input.source,
  sourceLabel: input.sourceLabel,
  path: input.path,
  readers: [input.runtimeKind],
  active: false,
  enabled: input.enabled,
  stateReason: input.stateReason ?? null,
  actions: {
    edit: false,
    delete: false,
    toggle: input.toggleReason === null,
    toggleReason: input.toggleReason,
  },
  revision: "api",
  content: null,
  loadOrder: input.loadOrder ?? null,
});
