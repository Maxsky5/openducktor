import { join } from "node:path";
import type { AgentAssetKind, AgentAssetLevel, RuntimeKind } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  resolveClaudeConfigDirectory,
  resolveClaudeUserFile,
  resolveCodexHomeDirectory,
  resolveOpenCodeConfigDirectory,
} from "../../domain/runtimes/runtime-directories";
import type { HostError } from "../../effect/host-errors";
import type { AgentAssetRoots, AgentAssetStore } from "../../ports/runtime-agent-asset-port";
import {
  type AntigravitySkillEntry,
  readAntigravitySkillEntries,
} from "./antigravity-skill-config";
import { realAssetPath } from "./asset-files";
import type { StoreBase } from "./asset-store-support";
import { createSkillFolderStore } from "./asset-stores";
import { claudeSettingsPaths, withClaudeOffStateCleared } from "./claude-settings";
import { withCodexSkillPolicy } from "./codex-skill-policy";
import { type ConfigTable, createConfigTableStore, type TableKind } from "./config-table-store";

export type RuntimeAssetHomes = {
  readonly claudeConfigDir: string;
  readonly claudeUserFile: string;
  readonly codexHome: string;
  readonly openCodeConfigDir: string;
  readonly antigravityConfigDir: string;
};

export const resolveRuntimeAssetHomes = (
  homeDir: string,
  env: NodeJS.ProcessEnv,
): RuntimeAssetHomes => ({
  claudeConfigDir: resolveClaudeConfigDirectory(env, homeDir, join),
  claudeUserFile: resolveClaudeUserFile(env, homeDir, join),
  codexHome: resolveCodexHomeDirectory(env, homeDir, join),
  openCodeConfigDir: resolveOpenCodeConfigDirectory(env, homeDir, join),
  antigravityConfigDir: join(homeDir, ".gemini", "config"),
});

export const antigravitySkillFolders = {
  user: (homes: RuntimeAssetHomes) => join(homes.antigravityConfigDir, "skills"),
  repository: (repoRoot: string) => join(repoRoot, ".agents", "skills"),
};

/** A location of definitions, before the host resolves its real path. */
export type StoreCandidate = {
  readonly readers: ReadonlyArray<RuntimeKind>;
  readonly path: string;
  readonly level: AgentAssetLevel;
  readonly build: (
    path: string,
    root: string | null,
    readers: ReadonlyArray<RuntimeKind>,
  ) => AgentAssetStore;
};

/** A location that only `reader` reads, such as a subagent folder. */
export const ownStore = (
  level: AgentAssetLevel,
  path: string,
  reader: RuntimeKind,
  create: (input: StoreBase & { path: string }) => AgentAssetStore,
): StoreCandidate => ({
  level,
  path,
  readers: [reader],
  build: (real, root, readers) => create({ level, source: level, path: real, readers, root }),
});

/** A table of one config file that only `reader` reads, such as `mcpServers` in `.mcp.json`. */
export const configTableStore = <Kind extends TableKind>(
  level: AgentAssetLevel,
  file: string,
  reader: RuntimeKind,
  section: ReadonlyArray<string>,
  table: ConfigTable<Kind>,
  source: AgentAssetStore["source"] = level,
): StoreCandidate => ({
  level,
  path: file,
  readers: [reader],
  build: (real, root, readers) =>
    createConfigTableStore({ level, source, file: real, readers, section, root, ...table }),
});

export type AgentAssetLocations = {
  readonly stores: ReadonlyArray<AgentAssetStore>;
  readonly antigravitySkillEntries: ReadonlyArray<AntigravitySkillEntry>;
};

/**
 * The skill folders, in the order of the placement rule, with every runtime that reads each one.
 * A new Antigravity user skill goes to its own folder. OpenCode reads `~/.claude/skills` by its
 * literal path, not through `CLAUDE_CONFIG_DIR`.
 */
type SkillFolder = { level: AgentAssetLevel; path: string; readers: RuntimeKind[] };

const skillFolders = (roots: AgentAssetRoots, homes: RuntimeAssetHomes): SkillFolder[] => {
  const home = roots.homeDir;
  const repo = roots.repoRoot;
  const claudeUserSkills = join(homes.claudeConfigDir, "skills");
  const folders: SkillFolder[] = [
    { level: "user", path: antigravitySkillFolders.user(homes), readers: ["antigravity"] },
    {
      level: "user",
      path: claudeUserSkills,
      readers:
        claudeUserSkills === join(home, ".claude", "skills") ? ["claude", "opencode"] : ["claude"],
    },
    { level: "user", path: join(home, ".agents", "skills"), readers: ["codex", "opencode"] },
    { level: "user", path: join(homes.codexHome, "skills"), readers: ["codex"] },
    { level: "user", path: join(homes.openCodeConfigDir, "skills"), readers: ["opencode"] },
    { level: "user", path: join(homes.openCodeConfigDir, "skill"), readers: ["opencode"] },
  ];
  if (!repo) return folders;
  return [
    ...folders,
    { level: "repository", path: join(repo, ".claude", "skills"), readers: ["claude", "opencode"] },
    {
      level: "repository",
      path: antigravitySkillFolders.repository(repo),
      readers: ["codex", "opencode", "antigravity"],
    },
    { level: "repository", path: join(repo, ".codex", "skills"), readers: ["codex"] },
    { level: "repository", path: join(repo, ".opencode", "skills"), readers: ["opencode"] },
    { level: "repository", path: join(repo, ".opencode", "skill"), readers: ["opencode"] },
  ];
};

/**
 * The stores that `runtimeKind` reads: the skill folders that runtimes share, then the `own`
 * locations of the runtime. Every runtime reads the skill folders of the Antigravity config too:
 * a folder that several runtimes read must have the same readers in the list of each runtime.
 */
export const loadAgentAssetLocations = (input: {
  runtimeKind: RuntimeKind;
  roots: AgentAssetRoots;
  homes: RuntimeAssetHomes;
  own: ReadonlyArray<StoreCandidate>;
  includeSkillFolders?: boolean;
}): Effect.Effect<AgentAssetLocations, HostError> =>
  Effect.gen(function* () {
    const { roots, homes, runtimeKind } = input;
    const includeSkillFolders = input.includeSkillFolders ?? true;
    const antigravityEntries = includeSkillFolders
      ? yield* readAntigravitySkillEntries(roots, homes.antigravityConfigDir)
      : [];
    const skills = includeSkillFolders
      ? [
          ...skillFolders(roots, homes),
          ...antigravityEntries.map(({ level, path }): SkillFolder => ({
            level,
            path,
            readers: ["antigravity"],
          })),
        ].map(({ level, path, readers }): StoreCandidate => ({
          level,
          path,
          readers,
          build: (real, root, storeReaders) =>
            createSkillFolderStore({
              level,
              source: level,
              path: real,
              readers: storeReaders,
              root,
            }),
        }))
      : [];
    const candidates = [...skills, ...input.own];
    const { repoRoot, resolved, antigravitySkillEntries } = yield* Effect.all(
      {
        repoRoot: roots.repoRoot ? realAssetPath(roots.repoRoot) : Effect.succeed(null),
        antigravitySkillEntries: Effect.forEach(
          antigravityEntries,
          (entry) => realAssetPath(entry.path).pipe(Effect.map((path) => ({ ...entry, path }))),
          { concurrency: "unbounded" },
        ),
        resolved: Effect.forEach(
          candidates,
          (candidate) =>
            realAssetPath(candidate.path).pipe(Effect.map((real) => ({ candidate, real }))),
          { concurrency: "unbounded" },
        ),
      },
      { concurrency: "unbounded" },
    );
    const claudeSettings = claudeSettingsPaths(homes.claudeConfigDir, roots.repoRoot);
    const stores = buildSameStoresOnce(resolved, repoRoot);
    const withReaderRules = (store: AgentAssetStore) => {
      const codex =
        store.kind === "skill" && store.readers.includes("codex")
          ? withCodexSkillPolicy(store)
          : store;
      if (!codex.readers.includes("claude")) return codex;
      const others = stores.filter(
        (other) => other !== store && other.kind === store.kind && other.readers.includes("claude"),
      );
      return withClaudeOffStateCleared(codex, claudeSettings, others);
    };
    return {
      stores: stores.filter((store) => store.readers.includes(runtimeKind)).map(withReaderRules),
      antigravitySkillEntries,
    };
  });

export const storesOf = (
  locations: AgentAssetLocations,
  runtimeKind: RuntimeKind,
  kind?: AgentAssetKind,
  level?: AgentAssetLevel,
): ReadonlyArray<AgentAssetStore> =>
  locations.stores.filter(
    (store) =>
      store.readers.includes(runtimeKind) &&
      (kind === undefined || store.kind === kind) &&
      (level === undefined || store.level === level),
  );

const buildSameStoresOnce = (
  resolved: ReadonlyArray<{ candidate: StoreCandidate; real: string }>,
  repoRoot: string | null,
): AgentAssetStore[] => {
  const groups = new Map<
    string,
    { candidate: StoreCandidate; real: string; root: string | null; readers: Set<RuntimeKind> }
  >();
  for (const { candidate, real } of resolved) {
    const root = candidate.level === "repository" ? repoRoot : null;
    const { id } = candidate.build(real, root, candidate.readers);
    const group = groups.get(id);
    if (group) for (const reader of candidate.readers) group.readers.add(reader);
    else groups.set(id, { candidate, real, root, readers: new Set(candidate.readers) });
  }
  return [...groups.values()].map(({ candidate, real, root, readers }) =>
    candidate.build(real, root, [...readers]),
  );
};
