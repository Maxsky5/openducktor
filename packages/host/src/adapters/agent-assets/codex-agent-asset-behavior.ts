import { CODEX_NATIVE_FIELDS } from "./codex-native-fields";
import { join } from "node:path";
import type { AgentAssetLevel } from "@openducktor/contracts";
import { Effect } from "effect";
import { configTableStore, ownStore, type StoreCandidate, storesOf } from "./agent-asset-locations";
import { createCodexAgentStore } from "./codex-agent-store";
import { tomlConfigCodec } from "./config-document-codecs";
import { codexMcpDialect } from "./mcp-table-dialects";
import type { AgentAssetRecord, RuntimeAgentAssetPort } from "../../ports/runtime-agent-asset-port";
import {
  type CodexAssetSettings,
  codexSkillEnabled,
  readCodexAssetSettings,
  readCodexManagedMcpLocks,
  setCodexSkillEnabled,
} from "./codex-agent-asset-config";
import {
  type CodexAssetController,
  createCodexCall,
  createCodexMcpOperations,
} from "./codex-agent-asset-mcp";
import {
  apiRecord,
  createRuntimeAgentAssetAdapter,
  NO_RUNTIME_TOGGLE,
  ANY_CASE,
  LOWER_CASE,
  type RuntimeAssetBehavior,
} from "./runtime-agent-asset-adapter";

export type { CodexAssetController } from "./codex-agent-asset-mcp";

/** The subagent folder and the MCP table of one Codex folder, such as `~/.codex`. */
const ownStores = (level: AgentAssetLevel, folder: string): StoreCandidate[] => [
  ownStore(level, join(folder, "agents"), "codex", createCodexAgentStore),
  configTableStore(level, join(folder, "config.toml"), "codex", ["mcp_servers"], {
    codec: tomlConfigCodec,
    dialect: codexMcpDialect,
  }),
];

/** The subagent folders and MCP tables of Codex. */
export const locateCodexStores: RuntimeAssetBehavior<CodexAssetSettings>["locate"] = (
  roots,
  homes,
) => {
  const sessionFolder = roots.sessionDirectory ?? roots.repoRoot;
  return Effect.succeed({
    found: null,
    stores: [
      ...ownStores("user", homes.codexHome),
      ...(sessionFolder ? ownStores("repository", join(sessionFolder, ".codex")) : []),
    ],
  });
};

export const createCodexAgentAssets = (input: {
  controller: CodexAssetController;
  runtimeId: string;
  readEnv: () => NodeJS.ProcessEnv;
}): RuntimeAgentAssetPort => {
  const { controller, runtimeId } = input;
  const call = createCodexCall(runtimeId);
  const mcp = createCodexMcpOperations(controller, runtimeId);

  const extras = (cwd: string, files: ReadonlyArray<AgentAssetRecord>, includeSkills: boolean) =>
    Effect.gen(function* () {
      const knownPaths = new Set(files.flatMap((record) => record.path ?? []));
      const [skills, servers] = yield* Effect.all(
        [
          includeSkills
            ? call("listSkills", () => controller.listAssetSkills(runtimeId, [cwd]))
            : Effect.succeed(null),
          call("listMcpServers", () => controller.listMcpServerStatuses(runtimeId, null)),
        ],
        { concurrency: "unbounded" },
      );
      const records: AgentAssetRecord[] = [];
      for (const skill of skills?.data.flatMap((entry) => entry.skills) ?? []) {
        const fromPlugin = Boolean(skill.pluginId);
        if (!fromPlugin && skill.scope !== "system" && skill.scope !== "admin") continue;
        if (knownPaths.has(skill.path)) continue;
        records.push(
          apiRecord({
            runtimeKind: "codex",
            kind: "skill",
            name: skill.name,
            description: skill.description || null,
            source: fromPlugin ? "plugin" : skill.scope === "admin" ? "managed" : "bundled",
            sourceLabel: skill.pluginId ?? null,
            path: skill.path,
            level: fromPlugin || skill.scope === "admin" ? "user" : null,
            enabled: skill.enabled,
            toggleReason: null,
          }),
        );
      }
      for (const server of servers) {
        if (!server.pluginId) continue;
        records.push(
          apiRecord({
            runtimeKind: "codex",
            kind: "mcp_server",
            name: server.name,
            description: null,
            source: "plugin",
            sourceLabel: server.pluginId,
            path: null,
            level: "user",
            enabled: server.runtimeStatus !== "disabled",
            toggleReason: NO_RUNTIME_TOGGLE,
          }),
        );
      }
      return records;
    });

  const behavior: RuntimeAssetBehavior<CodexAssetSettings> = {
    runtimeKind: "codex",
    locate: locateCodexStores,
    readSettings: ({ roots, homes, locations }, options) =>
      Effect.gen(function* () {
        const readSettingsEffect = readCodexAssetSettings({
          userConfigPath: join(homes.codexHome, "config.toml"),
          repoRoot: roots.sessionDirectory ?? roots.repoRoot,
          codexHome: homes.codexHome,
          skillStores: storesOf(locations, "codex", "skill"),
        });
        if (!options.sessionMcp) return yield* readSettingsEffect;
        const cwd = roots.sessionDirectory ?? roots.repoRoot ?? roots.homeDir;
        const [settings, layers] = yield* Effect.all(
          [
            readSettingsEffect,
            call("readConfigLayers", () => controller.readConfigLayers(runtimeId, cwd)),
          ],
          { concurrency: "unbounded" },
        );
        return {
          ...settings,
          managedMcpLocks: readCodexManagedMcpLocks(layers),
        };
      }),
    state: ({ settings }, store, entry, base) => {
      if (store.kind === "mcp_server") {
        const untrusted = store.level === "repository" ? settings.untrustedReason : null;
        return { ...base, enabled: base.enabled && untrusted === null, stateReason: untrusted };
      }
      if (store.kind === "skill") {
        const user = store.level === "user";
        return {
          enabled: codexSkillEnabled(settings, entry.path, entry.name),
          stateReason: null,
          toggle: user,
          toggleReason: user ? null : "Codex has no setting to turn off a repository skill.",
        };
      }
      return { ...base, toggleReason: "Codex has no setting to turn off a subagent." };
    },
    rank: ({ settings }, { kind, source, level }) => {
      // Codex does not load the MCP servers of an untrusted project, so a user copy stays active.
      if (kind === "mcp_server" && level === "repository" && settings.untrustedReason) return null;
      return source === "repository" || source === "user" ? (level === "repository" ? 2 : 1) : 0;
    },
    extras: ({ roots }, files, { catalog, sessionMcp }) =>
      catalog
        ? extras(roots.sessionDirectory ?? roots.repoRoot ?? roots.homeDir, files, !sessionMcp)
        : Effect.succeed([]),
    setEnabled: ({ settings }, record, enabled) =>
      setCodexSkillEnabled(settings.userConfigPath, record, enabled),
    sessionOverride: ({ settings }, record) => {
      if (record.origin !== "file") {
        return {
          lockedReason: "Codex plugin MCP servers cannot be toggled per session.",
          settingsAction: null,
          definition: null,
        };
      }
      if (record.level === "repository" && settings.untrustedReason) {
        return {
          lockedReason: settings.untrustedReason,
          settingsAction: null,
          definition: null,
        };
      }
      if (settings.managedMcpLocks.all || settings.managedMcpLocks.servers.has(record.name)) {
        return {
          lockedReason: "Locked by a managed Codex configuration layer above thread overrides.",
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
    mcpConnections: (roots) => mcp.connections(roots),
    startMcpSignIn: mcp.startSignIn,
    nameRules: { mcp_server: ANY_CASE, subagent: ANY_CASE, skill: LOWER_CASE },
    nativeFields: CODEX_NATIVE_FIELDS,
    assetsChanged: (kind) => {
      if (kind === "skill") controller.requestSkillCatalogReload(runtimeId);
    },
  };

  return createRuntimeAgentAssetAdapter({
    behavior,
    env: input.readEnv,
  });
};
