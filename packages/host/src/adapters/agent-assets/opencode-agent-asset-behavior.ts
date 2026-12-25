import type { ReadEnvironment } from "../../ports/user-environment-port";
import { OPENCODE_NATIVE_FIELDS } from "./opencode-native-fields";
import {
  findOpenCodeMcpNamespaceConflict,
  formatOpenCodeMcpNamespaceConflictReason,
  mapOpenCodeMcpStatus,
  type OpenCodeAgentAssets,
  type OpenCodeAssetMcpServer,
} from "@openducktor/adapters-opencode-sdk";
import type { AgentAssetMcpSignInResult, RuntimeMcpConnection } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError, toHostOperationError } from "../../effect/host-errors";
import type { AgentAssetRoots, RuntimeAgentAssetPort } from "../../ports/runtime-agent-asset-port";
import { configMcpRecords, mcpPolicyDenial } from "./opencode-config-records";
import { catalogAgentRecords, primaryAgentReason } from "./opencode-agent-records";
import { join } from "node:path";
import type { AgentAssetLevel } from "@openducktor/contracts";
import { configTableStore, ownStore, type StoreCandidate, storesOf } from "./agent-asset-locations";
import { pathExists, readAssetTextOrFailure, realAssetPath } from "./asset-files";
import { openCodeConfigCodec } from "./config-document-codecs";
import { createOpenCodeAgentStore } from "./opencode-agent-store";
import {
  isOpenCodeV1McpEntry,
  isOpenCodeV2McpEntry,
  isOpenCodeV2McpTable,
  openCodeAgentDialect,
  openCodeMcpDialect,
  openCodeV1McpDialect,
} from "./opencode-table-dialects";
import {
  type OpenCodeAssetSettings,
  type OpenCodeSource,
  parseConfig,
  readOpenCodeSettings,
  SYSTEM_CONFIG_DIR,
} from "./opencode-asset-settings";
import { setSkillEnabled, skillState } from "./opencode-skill-policies";
import {
  catalogSkillRecords,
  readSkillRealPaths,
  skillRank,
  unusedSkillReason,
} from "./opencode-skill-catalog";
import {
  ANY_CASE,
  createRuntimeAgentAssetAdapter,
  LOWER_CASE,
  type NameRule,
  type RuntimeAssetBehavior,
} from "./runtime-agent-asset-adapter";

const MCP_SETTLE_MS = 10_000;

const nativeCall = <A>(operation: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => toHostOperationError(cause, `opencodeAgentAssets.${operation}`),
  });

const scopeDirectory = (roots: AgentAssetRoots) =>
  roots.sessionDirectory ?? roots.repoRoot ?? roots.homeDir;

const toConnection = (server: OpenCodeAssetMcpServer): RuntimeMcpConnection => {
  const mapped = mapOpenCodeMcpStatus(server.status);
  let signIn: RuntimeMcpConnection["signIn"] = null;
  if (mapped.state === "needs_sign_in") {
    signIn = server.integrationId
      ? { via: "runtime" }
      : { via: "cli", instructions: `Run \`opencode mcp auth ${server.name}\` in a terminal.` };
  }
  return {
    name: server.name,
    state: mapped.state,
    error: mapped.error,
    signIn,
  };
};

const OPENCODE_SUBAGENT_NAME: NameRule = {
  pattern: /^[A-Za-z0-9][A-Za-z0-9_-]*$/,
  rule: "use letters, digits, hyphens, and underscores, and start with a letter or digit",
};

/** The OpenCode config files of one folder, in the order that OpenCode loads them. */
const configsIn = (folder: string) =>
  [join(folder, "opencode.json"), join(folder, "opencode.jsonc")] as const;

type ConfigFiles = { readonly target: string; readonly files: ReadonlyArray<string> };

/** The config files of one level that exist, and the file that gets a new entry. */
const findConfigFiles = (candidates: readonly [string, ...string[]]) =>
  Effect.gen(function* () {
    const existing = yield* Effect.filter(candidates, pathExists);
    const target = existing[0] ?? candidates[0];
    return { target, files: existing.length > 0 ? existing : [target] } satisfies ConfigFiles;
  });

type FoundConfigs = { readonly user: ConfigFiles; readonly repository: ConfigFiles | null };

/** The agent folders of one config folder, and the MCP and agent tables of its config files. */
const ownStores = (
  level: AgentAssetLevel,
  configDir: string,
  files: ReadonlyArray<string>,
): StoreCandidate[] => [
  ...["agents", "agent"].map((folder) =>
    ownStore(level, join(configDir, folder), "opencode", createOpenCodeAgentStore),
  ),
  ...files.flatMap((file) => [
    configTableStore(level, file, "opencode", ["mcp", "servers"], {
      codec: openCodeConfigCodec,
      dialect: openCodeMcpDialect,
      sectionApplies: isOpenCodeV2McpTable,
      isEntry: isOpenCodeV2McpEntry,
    }),
    configTableStore(level, file, "opencode", ["mcp"], {
      codec: openCodeConfigCodec,
      dialect: openCodeV1McpDialect,
      isEntry: isOpenCodeV1McpEntry,
    }),
    configTableStore(level, file, "opencode", ["agents"], {
      codec: openCodeConfigCodec,
      dialect: openCodeAgentDialect,
    }),
  ]),
];

/** The agent folders, and the MCP and agent tables of the config files of OpenCode. */
export const locateOpenCodeStores: RuntimeAssetBehavior<
  OpenCodeAssetSettings,
  FoundConfigs
>["locate"] = (roots, homes) =>
  Effect.gen(function* () {
    const repo = roots.sessionDirectory ?? roots.repoRoot;
    const [user, repository] = yield* Effect.all(
      [
        findConfigFiles(configsIn(homes.openCodeConfigDir)),
        // OpenCode merges the repository files and then `.opencode`, so `.opencode` wins.
        repo
          ? findConfigFiles([...configsIn(repo), ...configsIn(join(repo, ".opencode"))])
          : Effect.succeed(null),
      ],
      { concurrency: "unbounded" },
    );
    return {
      found: { user, repository },
      stores: [
        ...ownStores("user", homes.openCodeConfigDir, user.files),
        ...(repo && repository
          ? ownStores("repository", join(repo, ".opencode"), repository.files)
          : []),
      ],
    };
  });

const createOpenCodeAssetBehavior = (
  assets: OpenCodeAgentAssets,
): RuntimeAssetBehavior<OpenCodeAssetSettings, FoundConfigs> => {
  const readSkillCatalog = (directory: string) =>
    Effect.gen(function* () {
      const skills = yield* nativeCall("listSkills", () => assets.listSkills(directory));
      return yield* Effect.forEach(
        skills,
        (skill) =>
          realAssetPath(skill.path).pipe(Effect.map((realPath) => ({ ...skill, realPath }))),
        { concurrency: "unbounded" },
      );
    });

  const readSettings: RuntimeAssetBehavior<OpenCodeAssetSettings, FoundConfigs>["readSettings"] = (
    { locations, roots, homes, found },
    { catalog, sessionMcp },
  ) =>
    Effect.gen(function* () {
      const repo = roots.sessionDirectory ?? roots.repoRoot;
      const directory = scopeDirectory(roots);
      const sources = yield* nativeCall("listConfigSources", () =>
        assets.listConfigSources(directory),
      );
      const [repoRealPath, configDirRealPath, systemDir] = yield* Effect.all(
        [
          repo === null ? Effect.succeed(null) : realAssetPath(repo),
          realAssetPath(homes.openCodeConfigDir),
          realAssetPath(SYSTEM_CONFIG_DIR),
        ],
        { concurrency: "unbounded" },
      );
      const levelRoots = {
        repoRoot: repo,
        repoRealPath,
        configDir: homes.openCodeConfigDir,
        configDirRealPath,
      };
      const resolved = yield* Effect.forEach(
        sources,
        (source) =>
          Effect.gen(function* () {
            const realPath = source.path === null ? null : yield* realAssetPath(source.path);
            return { ...source, realPath } satisfies OpenCodeSource;
          }),
        { concurrency: "unbounded" },
      );
      const target = (file: string) =>
        Effect.gen(function* () {
          const { file: read, failure } = yield* readAssetTextOrFailure(file);
          const parsed = yield* Effect.result(parseConfig(file, read?.text ?? ""));
          return {
            file,
            realPath: yield* realAssetPath(file),
            readOnlyReason: failure ?? (parsed._tag === "Failure" ? parsed.failure.message : null),
          };
        });
      const [userTarget, repositoryTarget] = yield* Effect.all(
        [
          target(found.user.target),
          found.repository ? target(found.repository.target) : Effect.succeed(null),
        ],
        { concurrency: "unbounded" },
      );
      const settings = yield* readOpenCodeSettings({
        sources: resolved,
        systemDir,
        toggleTargets: { user: userTarget, repository: repositoryTarget },
        levelRoots,
      });
      const loadCatalogAssets = catalog && !sessionMcp;
      const [agents, skills, skillRealPaths] = yield* Effect.all(
        [
          loadCatalogAssets
            ? nativeCall("listAgents", () => assets.listAgents(directory))
            : Effect.succeed(null),
          loadCatalogAssets ? readSkillCatalog(directory) : Effect.succeed(null),
          loadCatalogAssets
            ? readSkillRealPaths(storesOf(locations, "opencode", "skill"))
            : Effect.succeed(new Map<string, string>()),
        ],
        { concurrency: "unbounded" },
      );
      const configFiles = [...found.user.files, ...(found.repository?.files ?? [])];
      return { ...settings, agents, skills, skillRealPaths, configFiles };
    });

  return {
    runtimeKind: "opencode",
    locate: locateOpenCodeStores,
    readSettings,
    state: (context, store, entry, base) => {
      if (store.kind === "skill") {
        const state = skillState(context, entry.key, store.level);
        const unused = unusedSkillReason(context, entry.path);
        if (!unused) return state;
        return {
          ...state,
          stateReason: state.stateReason ?? unused,
          toggle: false,
          toggleReason: state.toggle ? unused : state.toggleReason,
        };
      }
      if (entry.invalidReason) {
        return {
          enabled: false,
          stateReason: `OpenCode does not load this entry. ${entry.invalidReason}`,
          toggle: false,
          toggleReason: "Fix the entry first.",
        };
      }
      const denied = store.kind === "mcp_server" ? mcpPolicyDenial(context, entry.key) : null;
      if (denied) {
        return {
          enabled: false,
          stateReason: denied,
          toggle: false,
          toggleReason: `${denied} Change the policy there.`,
        };
      }
      const primary = store.kind === "subagent" ? primaryAgentReason(context, entry.name) : null;
      return { ...base, stateReason: primary };
    },
    rank: (context, record, storeOrder) => {
      const { kind, source, name, enabled } = record;
      if (source === "bundled") return -1;
      if (kind === "skill") return skillRank(context, record, storeOrder);
      if (record.origin === "file" && record.entry.invalidReason) return null;
      if (kind === "subagent") {
        const { agents } = context.settings;
        const agent = agents?.find((item) => item.id === name);
        // OpenCode does not run a primary or hidden agent as a subagent.
        if (agent && (agent.mode === "primary" || agent.hidden)) return null;
        if (agents && !agent && enabled) return null;
        return storeOrder ?? -1;
      }
      if (record.origin === "api") return storeOrder ?? -1;
      const { path } = record.store;
      return context.settings.sources.findLastIndex((item) => item.realPath === path);
    },
    extras: (context, fileRecords, { sessionMcp }) =>
      Effect.succeed(
        sessionMcp
          ? configMcpRecords(context)
          : [
              ...configMcpRecords(context),
              ...catalogAgentRecords(context, fileRecords),
              ...catalogSkillRecords(context, fileRecords),
            ],
      ),
    setEnabled: (context, record, enabled) =>
      Effect.gen(function* () {
        if (record.kind === "skill" && record.origin === "file") {
          return yield* setSkillEnabled(context, record.entry.key, record.store.level, enabled);
        }
        return yield* new HostValidationError({
          field: "definition",
          message: `OpenCode has no setting to turn off ${record.name}.`,
        });
      }),
    sessionOverride: (context, record, activeServers) => {
      if (record.origin === "file" && record.entry.invalidReason) {
        return {
          lockedReason:
            record.stateReason ??
            `OpenCode does not load this entry. ${record.entry.invalidReason}`,
          settingsAction: "agent_assets",
          definition: null,
        };
      }
      const denied = mcpPolicyDenial(context, record.name);
      if (denied) {
        return {
          lockedReason: denied,
          settingsAction: null,
          definition: null,
        };
      }
      const conflict = findOpenCodeMcpNamespaceConflict(
        record.name,
        activeServers.map((other) => other.name),
      );
      if (conflict) {
        return {
          lockedReason: formatOpenCodeMcpNamespaceConflictReason(record.name, conflict),
          settingsAction: null,
          definition: null,
        };
      }
      return {
        lockedReason: null,
        settingsAction: null,
        definition: null,
      };
    },
    mcpConnections: (roots, readContext) =>
      Effect.gen(function* () {
        const [servers, context] = yield* Effect.all(
          [
            nativeCall("readMcpServers", () =>
              assets.readMcpServers(scopeDirectory(roots), Date.now() + MCP_SETTLE_MS),
            ),
            readContext,
          ],
          { concurrency: "unbounded" },
        );
        const reported = new Set(servers.map((server) => server.name));
        const connections = servers.map(toConnection);
        for (const store of storesOf(context.locations, "opencode", "mcp_server")) {
          for (const entry of yield* store.list()) {
            if (entry.disabledInEntry || reported.has(entry.key)) continue;
            if (mcpPolicyDenial(context, entry.key)) continue;
            reported.add(entry.key);
            connections.push({ name: entry.key, state: "connecting", error: null, signIn: null });
          }
        }
        return connections;
      }),
    startMcpSignIn: (roots, serverName) =>
      nativeCall("startMcpSignIn", () =>
        assets.startMcpSignIn(scopeDirectory(roots), serverName),
      ).pipe(
        Effect.map((started) => ({
          authorizationUrl: started.authorizationUrl,
          completion: Effect.promise((): Promise<AgentAssetMcpSignInResult> => started.completion),
        })),
      ),
    nameRules: { mcp_server: ANY_CASE, subagent: OPENCODE_SUBAGENT_NAME, skill: LOWER_CASE },
    nativeFields: OPENCODE_NATIVE_FIELDS,
  };
};

export type OpenCodeAgentAssetFactory = (
  assets: OpenCodeAgentAssets,
  options?: { readonly readEnv?: ReadEnvironment | undefined },
) => RuntimeAgentAssetPort;

export const createOpenCodeAgentAssetAdapter = (input: {
  assets: OpenCodeAgentAssets;
  readEnv: ReadEnvironment;
}): RuntimeAgentAssetPort =>
  createRuntimeAgentAssetAdapter({
    behavior: createOpenCodeAssetBehavior(input.assets),
    readEnv: input.readEnv,
  });
