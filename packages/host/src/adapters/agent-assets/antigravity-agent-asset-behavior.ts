import type { ReadEnvironment } from "../../ports/user-environment-port";
import { ANTIGRAVITY_NATIVE_FIELDS } from "./antigravity-native-fields";
import { join } from "node:path";
import type { AgentAssetKind, AgentAssetLevel, AgentAssetSource } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type {
  AgentAssetStoreEntry,
  RuntimeAgentAssetPort,
} from "../../ports/runtime-agent-asset-port";
import { listAssetFolder, realAssetPath } from "./asset-files";
import { flag, readJsonSettings } from "./asset-store-support";
import { entryReadsSkill } from "./antigravity-skill-config";
import { jsonConfigCodec } from "./config-document-codecs";
import {
  antigravitySkillFolders,
  configTableStore,
  ownStore,
  type StoreCandidate,
} from "./agent-asset-locations";
import { ANTIGRAVITY_MODEL } from "./agent-asset-settings";
import { createMarkdownAgentStore, createSkillFolderStore } from "./asset-stores";
import { createConfigTableStore } from "./config-table-store";
import { antigravityMcpDialect } from "./mcp-table-dialects";
import { readJsonPath } from "./native-documents";
import {
  apiRecord,
  createRuntimeAgentAssetAdapter,
  NO_RUNTIME_TOGGLE,
  ANY_CASE,
  LOWER_CASE,
  type RuntimeAssetBehavior,
  type RuntimeAssetContext,
} from "./runtime-agent-asset-adapter";

type AntigravitySettings = {
  readonly repositorySkills: string | null;
  readonly userSkills: string;
};

type Context = RuntimeAssetContext<AntigravitySettings>;

const skillRanks = ({ settings, locations }: Context, path: string, key: string): number[] => [
  ...(path === settings.repositorySkills ? [5] : []),
  ...(path === settings.userSkills ? [3] : []),
  ...locations.antigravitySkillEntries.flatMap((entry) =>
    entry.path === path && entryReadsSkill(entry, key) ? [entry.workspace ? 4 : 1] : [],
  ),
];
const BUILT_IN_SKILL_RANK = 2;

const skillsIn = (path: string) =>
  createSkillFolderStore({
    level: "user",
    source: "user",
    path,
    readers: ["antigravity"],
    root: null,
  }).list();
const mcpServersIn = (file: string) =>
  createConfigTableStore({
    level: "user",
    source: "user",
    file,
    readers: ["antigravity"],
    section: ["mcpServers"],
    root: null,
    codec: jsonConfigCodec,
    dialect: antigravityMcpDialect,
  }).list();

const readOnlyRecord = (input: {
  kind: AgentAssetKind;
  name: string;
  entry: AgentAssetStoreEntry;
  source: AgentAssetSource;
  sourceLabel: string | null;
  enabled: boolean;
  stateReason: string | null;
}) =>
  apiRecord({
    runtimeKind: "antigravity",
    kind: input.kind,
    name: input.name,
    description: input.entry.description,
    source: input.source,
    sourceLabel: input.sourceLabel,
    path: input.entry.path,
    level: input.source === "bundled" ? null : "user",
    enabled: input.enabled && !input.entry.disabledInEntry,
    stateReason: input.stateReason,
    toggleReason: NO_RUNTIME_TOGGLE,
  });

const pluginRecords = (configDir: string, includeSkills: boolean) =>
  Effect.gen(function* () {
    const folder = join(configDir, "plugins");
    const config = yield* readJsonSettings(join(configDir, "config.json"));
    const plugins = (yield* listAssetFolder(folder)).filter(
      (item) => item.isDirectory && !item.name.startsWith("."),
    );
    const lists = yield* Effect.forEach(
      plugins,
      ({ name: plugin }) =>
        Effect.gen(function* () {
          const root = join(folder, plugin);
          const manifest = yield* readJsonSettings(join(root, "plugin.json"));
          const enabled =
            flag.parse(readJsonPath(config, ["plugins", plugin, "enabled"])) ??
            flag.parse(manifest.disabled) !== true;
          const base = {
            source: "plugin" as const,
            sourceLabel: plugin,
            enabled,
            stateReason: enabled ? null : `The plugin ${plugin} is off.`,
          };
          const [skills, servers] = yield* Effect.all(
            [
              includeSkills ? skillsIn(join(root, "skills")) : Effect.succeed([]),
              mcpServersIn(join(root, "mcp_config.json")),
            ],
            { concurrency: "unbounded" },
          );
          return [
            ...skills.map((entry) =>
              readOnlyRecord({ ...base, kind: "skill", name: entry.name, entry }),
            ),
            ...servers.map((entry) =>
              readOnlyRecord({
                ...base,
                kind: "mcp_server",
                name: `${plugin}_${entry.key}`,
                entry,
              }),
            ),
          ];
        }),
      { concurrency: "unbounded" },
    );
    return lists.flat();
  });

const builtInSkillRecords = (homeDir: string) =>
  skillsIn(join(homeDir, ".gemini", "antigravity-cli", "builtin", "skills")).pipe(
    Effect.map((entries) =>
      entries.map((entry) =>
        readOnlyRecord({
          kind: "skill",
          name: entry.name,
          entry,
          source: "bundled",
          sourceLabel: null,
          enabled: true,
          stateReason: null,
        }),
      ),
    ),
  );

/** Antigravity reads a subagent from `<name>.md` and from `<name>/agent.md`. */
const agentFolders = (level: AgentAssetLevel, path: string): StoreCandidate[] =>
  [undefined, "agent.md"].map((entryFile) =>
    ownStore(level, path, "antigravity", (base) =>
      createMarkdownAgentStore({
        ...base,
        nameFrom: "frontmatter",
        entryFile,
        model: ANTIGRAVITY_MODEL,
      }),
    ),
  );

/** The subagent folders and the MCP table of Antigravity. */
export const locateAntigravityStores: RuntimeAssetBehavior<AntigravitySettings>["locate"] = (
  roots,
  homes,
) =>
  Effect.succeed({
    found: null,
    stores: [
      ...agentFolders("user", join(homes.antigravityConfigDir, "agents")),
      configTableStore(
        "user",
        join(homes.antigravityConfigDir, "mcp_config.json"),
        "antigravity",
        ["mcpServers"],
        { codec: jsonConfigCodec, dialect: antigravityMcpDialect },
      ),
      ...(roots.repoRoot
        ? agentFolders("repository", join(roots.repoRoot, ".agents", "agents"))
        : []),
    ],
  });

const behavior: RuntimeAssetBehavior<AntigravitySettings> = {
  runtimeKind: "antigravity",
  locate: locateAntigravityStores,
  readSettings: ({ roots, homes }) =>
    Effect.all(
      {
        repositorySkills: roots.repoRoot
          ? realAssetPath(antigravitySkillFolders.repository(roots.repoRoot))
          : Effect.succeed(null),
        userSkills: realAssetPath(antigravitySkillFolders.user(homes)),
      },
      { concurrency: "unbounded" },
    ),
  // Antigravity turns a subagent off with `disabled: true`, which OpenDucktor reads but cannot set.
  state: (context, store, entry, base) =>
    store.kind === "skill" && skillRanks(context, store.path, entry.key).length === 0
      ? null
      : { ...base, enabled: base.enabled && !entry.disabledInEntry },
  rank: (context, record) => {
    if (record.source === "plugin") return 0;
    if (record.source === "bundled") return BUILT_IN_SKILL_RANK;
    if (record.kind === "skill" && record.origin === "file") {
      return Math.max(...skillRanks(context, record.store.path, record.entry.key));
    }
    return record.level === "repository" ? 2 : 1;
  },
  extras: ({ roots, homes }, _files, { catalog, sessionMcp }) => {
    if (!catalog) return Effect.succeed([]);
    if (sessionMcp) return pluginRecords(homes.antigravityConfigDir, false);
    return Effect.all(
      [builtInSkillRecords(roots.homeDir), pluginRecords(homes.antigravityConfigDir, true)],
      { concurrency: "unbounded" },
    ).pipe(Effect.map((lists) => lists.flat()));
  },
  mcpConnections: () => Effect.succeed([]),
  sessionMcpNote: "Antigravity does not support per-session MCP changes.",
  startMcpSignIn: () =>
    Effect.fail(
      new HostValidationError({
        field: "serverName",
        message: "Antigravity has no sign-in call for other apps. Sign in to the server in agy.",
      }),
    ),
  nameRules: { mcp_server: ANY_CASE, subagent: LOWER_CASE, skill: LOWER_CASE },
  nativeFields: ANTIGRAVITY_NATIVE_FIELDS,
};

export const createAntigravityAgentAssetAdapter = (input: {
  readEnv: ReadEnvironment;
}): RuntimeAgentAssetPort => createRuntimeAgentAssetAdapter({ behavior, readEnv: input.readEnv });
