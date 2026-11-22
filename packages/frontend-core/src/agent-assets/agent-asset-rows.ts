import {
  AGENT_ASSET_RUNTIME_KINDS,
  type AgentAssetDefinition,
  type AgentAssetKind,
  type AgentAssetLevel,
  type AgentAssetNativeField,
  type AgentAssetNativeFields,
  type RuntimeKind,
  type RuntimeAgentAssets,
  type RuntimeMcpConnection,
} from "@openducktor/contracts";

export type AgentAssetRuntimeSnapshot = {
  runtimeKind: RuntimeKind;
  assets:
    | { status: "loading" }
    | { status: "unavailable"; reason: string }
    | { status: "failed"; reason: string }
    | {
        status: "loaded";
        definitions: readonly AgentAssetDefinition[];
        creatable: RuntimeAgentAssets["creatable"];
        nativeFields: AgentAssetNativeFields;
      };
  connections: readonly RuntimeMcpConnection[] | null;
  connectionsError: string | null;
};

export type AgentAssetCopy = {
  id: string;
  definition: AgentAssetDefinition;
  byRuntime: Partial<Record<RuntimeKind, AgentAssetDefinition>>;
  activeIn: RuntimeKind[];
};

export type AgentAssetConnection =
  | { status: "checking" }
  | { status: "unknown"; error: string }
  | { status: "known"; connection: RuntimeMcpConnection };

export type AgentAssetCell =
  | { state: "loading" }
  | { state: "not_available" }
  | { state: "not_present" }
  | { state: "unused"; reason: string }
  | {
      state: "enabled" | "disabled";
      definition: AgentAssetDefinition;
      connection: AgentAssetConnection | null;
    };

export type AgentAssetRow = {
  key: string;
  kind: AgentAssetKind;
  name: string;
  description: string | null;
  levels: AgentAssetLevel[];
  copies: AgentAssetCopy[];
  primaryCopy: AgentAssetCopy;
  cells: Partial<Record<RuntimeKind, AgentAssetCell>>;
  searchText: string;
};

const LEVEL_ORDER: readonly AgentAssetLevel[] = ["user", "repository"];

const cellFor = (
  snapshot: AgentAssetRuntimeSnapshot,
  copies: readonly AgentAssetCopy[],
  kind: AgentAssetKind,
  name: string,
): AgentAssetCell => {
  const { assets } = snapshot;
  if (assets.status === "loading") return { state: "loading" };
  if (assets.status === "unavailable" || assets.status === "failed") {
    return { state: "not_available" };
  }
  const definitions = copies.flatMap((copy) => {
    const item = copy.byRuntime[snapshot.runtimeKind];
    return item ? [item] : [];
  });
  const definition = definitions.find((item) => item.active);
  if (!definition) {
    if (definitions.length === 0) return { state: "not_present" };
    return {
      state: "unused",
      reason:
        definitions.find((item) => item.stateReason)?.stateReason ??
        "The runtime does not use any of these definitions.",
    };
  }
  return {
    state: definition.enabled ? "enabled" : "disabled",
    definition,
    connection: kind === "mcp_server" ? connectionOf(snapshot, name) : null,
  };
};

const connectionOf = (
  snapshot: AgentAssetRuntimeSnapshot,
  name: string,
): AgentAssetConnection | null => {
  if (snapshot.connectionsError !== null) {
    return { status: "unknown", error: snapshot.connectionsError };
  }
  if (snapshot.connections === null) return { status: "checking" };
  const connection = snapshot.connections.find((item) => item.name === name);
  return connection ? { status: "known", connection } : null;
};

export const buildAgentAssetRows = (
  snapshots: readonly AgentAssetRuntimeSnapshot[],
  kind: AgentAssetKind,
): AgentAssetRow[] => {
  const groups = new Map<string, Map<string, AgentAssetCopy>>();
  for (const snapshot of snapshots) {
    if (snapshot.assets.status !== "loaded") continue;
    for (const definition of snapshot.assets.definitions) {
      if (definition.kind !== kind) continue;
      const copies = groups.get(definition.name) ?? new Map<string, AgentAssetCopy>();
      groups.set(definition.name, copies);
      const copy = copies.get(definition.id) ?? {
        id: definition.id,
        definition,
        byRuntime: {},
        activeIn: [],
      };
      copy.byRuntime[snapshot.runtimeKind] = definition;
      if (definition.active) copy.activeIn.push(snapshot.runtimeKind);
      copies.set(definition.id, copy);
    }
  }
  return [...groups.entries()]
    .flatMap(([name, byId]): AgentAssetRow[] => {
      const copies = [...byId.values()];
      const primaryCopy = copies.find((copy) => copy.activeIn.length > 0) ?? copies[0];
      if (!primaryCopy) return [];
      const definitions = copies.map((copy) => copy.definition);
      const described =
        copies.find((copy) => copy.activeIn.length > 0 && copy.definition.description) ??
        copies.find((copy) => copy.definition.description);
      const levels = new Set(definitions.flatMap((item) => (item.level ? [item.level] : [])));
      const cells: Partial<Record<RuntimeKind, AgentAssetCell>> = {};
      for (const snapshot of snapshots) {
        cells[snapshot.runtimeKind] = cellFor(snapshot, copies, kind, name);
      }
      const description = described?.definition.description ?? null;
      return [
        {
          key: `${kind}:${name}`,
          kind,
          name,
          description,
          levels: LEVEL_ORDER.filter((level) => levels.has(level)),
          copies,
          primaryCopy,
          cells,
          searchText: `${name}\n${description ?? ""}`.toLowerCase(),
        },
      ];
    })
    .sort((left, right) => left.name.localeCompare(right.name));
};

export const filterAgentAssetRows = (rows: readonly AgentAssetRow[], query: string) => {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...rows];
  return rows.filter((row) => row.searchText.includes(needle));
};

type ReadResult<Data> = { data: Data | undefined; error: Error | null };

export const toAgentAssetRuntimeSnapshot = (input: {
  runtimeKind: RuntimeKind;
  readiness: { state: "ready" | "checking" | "blocked"; message: string | null };
  list: ReadResult<Pick<RuntimeAgentAssets, "definitions" | "creatable" | "nativeFields">>;
  connections: ReadResult<{ servers: readonly RuntimeMcpConnection[] }>;
}): AgentAssetRuntimeSnapshot => {
  const { readiness, list, connections } = input;
  const assets = ((): AgentAssetRuntimeSnapshot["assets"] => {
    if (readiness.state === "blocked") {
      return { status: "unavailable", reason: readiness.message ?? "The runtime is not ready." };
    }
    if (readiness.state === "checking" && !list.data) return { status: "loading" };
    if (list.error) return { status: "failed", reason: list.error.message };
    if (list.data) {
      return {
        status: "loaded",
        definitions: list.data.definitions,
        creatable: list.data.creatable,
        nativeFields: list.data.nativeFields,
      };
    }
    return { status: "loading" };
  })();
  return {
    runtimeKind: input.runtimeKind,
    assets,
    connections: connections.error ? null : (connections.data?.servers ?? null),
    connectionsError: connections.error?.message ?? null,
  };
};

export const copyRuntimes = (copy: AgentAssetCopy): RuntimeKind[] =>
  AGENT_ASSET_RUNTIME_KINDS.filter((runtimeKind) => copy.byRuntime[runtimeKind] !== undefined);

export const listingRuntime = (copy: AgentAssetCopy): RuntimeKind => {
  const runtimeKind = copyRuntimes(copy)[0];
  if (!runtimeKind) throw new Error(`No runtime lists the copy ${copy.id}.`);
  return runtimeKind;
};

export type AgentAssetCreatable = RuntimeAgentAssets["creatable"][number];

export type AgentAssetRuntimeCreatable = {
  runtimeKind: RuntimeKind;
  creatable: readonly AgentAssetCreatable[] | null;
  nativeFields: AgentAssetNativeFields | null;
};

export const creatableOfSnapshots = (
  snapshots: readonly AgentAssetRuntimeSnapshot[],
): AgentAssetRuntimeCreatable[] =>
  snapshots.map(({ runtimeKind, assets }) => ({
    runtimeKind,
    creatable: assets.status === "loaded" ? assets.creatable : null,
    nativeFields: assets.status === "loaded" ? assets.nativeFields : null,
  }));

export type AgentAssetTargets = {
  runtimes: readonly RuntimeKind[];
  /** The locations where the runtime can create a definition, in its order of preference. */
  locations: (
    runtimeKind: RuntimeKind,
    kind: AgentAssetKind,
    level: AgentAssetLevel,
  ) => readonly AgentAssetCreatable[];
  canCreate: (runtimeKind: RuntimeKind, kind: AgentAssetKind, level: AgentAssetLevel) => boolean;
  /** The native fields of `kind` that the runtime reads, for the editor. */
  nativeFields: (
    runtimeKind: RuntimeKind,
    kind: AgentAssetKind,
  ) => readonly AgentAssetNativeField[];
};

export const agentAssetTargets = (
  runtimes: readonly AgentAssetRuntimeCreatable[],
): AgentAssetTargets => {
  const locations: AgentAssetTargets["locations"] = (runtimeKind, kind, level) =>
    runtimes
      .find((item) => item.runtimeKind === runtimeKind)
      ?.creatable?.filter((item) => item.kind === kind && item.level === level) ?? [];
  return {
    runtimes: runtimes.map((item) => item.runtimeKind),
    locations,
    canCreate: (runtimeKind, kind, level) => locations(runtimeKind, kind, level).length > 0,
    nativeFields: (runtimeKind, kind) =>
      runtimes.find((item) => item.runtimeKind === runtimeKind)?.nativeFields?.[kind] ?? [],
  };
};

export type AgentAssetAddTarget =
  | { status: "ready"; copy: AgentAssetCopy; level: AgentAssetLevel }
  | { status: "read_only" }
  | { status: "no_store"; level: AgentAssetLevel };

export const addTarget = (
  targets: AgentAssetTargets,
  row: AgentAssetRow,
  runtimeKind: RuntimeKind,
): AgentAssetAddTarget => {
  const editable = row.copies.filter(
    (copy) => copy.definition.actions.edit && copy.definition.content && copy.definition.level,
  );
  const copy = editable.find((item) => item.activeIn.length > 0) ?? editable[0];
  const level = copy?.definition.level;
  if (!copy || !level) return { status: "read_only" };
  if (!targets.canCreate(runtimeKind, row.kind, level)) return { status: "no_store", level };
  return { status: "ready", copy, level };
};
