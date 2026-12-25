import { CLAUDE_NATIVE_FIELDS } from "./claude-native-fields";
import { join } from "node:path";
import type {
  AgentAssetKind,
  AgentAssetLevel,
  AgentAssetSource,
  RuntimeMcpConnection,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { type HostError, HostOperationError, HostValidationError } from "../../effect/host-errors";
import { type AgentAssetRecord, type AgentAssetRoots } from "../../ports/runtime-agent-asset-port";
import {
  type ClaudeAssetQueryFactory,
  type ClaudeAssetRuntime,
  type ClaudeCliRunner,
  createClaudeCliRunner,
  readClaudeMcpConnections,
  readClaudeNativeAssets,
} from "../claude/claude-agent-assets";
import { mapClaudeMcpConnectionState } from "../claude/claude-agent-sdk-session-mcp";
import { readAssetText } from "./asset-files";
import {
  configTableStore,
  ownStore,
  resolveRuntimeAssetHomes,
  storesOf,
} from "./agent-asset-locations";
import { CLAUDE_MODEL } from "./agent-asset-settings";
import { createMarkdownAgentStore } from "./asset-stores";
import { jsonConfigCodec } from "./config-document-codecs";
import { claudeMcpDialect } from "./mcp-table-dialects";
import { parseOrFix } from "./asset-store-support";
import type { McpEntryWriter } from "./config-table-store";
import {
  type JsonObject,
  type NativeValue,
  parseJsonDocument,
  readJsonPath,
} from "./native-documents";
import {
  type ClaudeSettingsPaths,
  claudeSettingsPaths,
  claudeToggleFile,
  decide,
  decideMcp,
  decideClaudeSessionMcpOverride,
  editSettings,
  isDenyOf,
  readSettingsFile,
  type SettingsFile,
  stringList,
  writeClaudeToggle,
} from "./claude-settings";
import { editJsonDocument } from "./jsonc-edits";
import {
  apiRecord,
  createRuntimeAgentAssetAdapter,
  NO_RUNTIME_TOGGLE,
  ANY_CASE,
  LOWER_CASE,
  type RuntimeAssetBehavior,
  type RuntimeAssetContext,
  type RuntimeAssetState,
} from "./runtime-agent-asset-adapter";

type ClaudeSettings = {
  readonly files: ReadonlyArray<SettingsFile>;
  readonly paths: ClaudeSettingsPaths;
  readonly disabledMcpServers: ReadonlyArray<string>;
};

type Context = RuntimeAssetContext<ClaudeSettings>;

const stateOf = (
  context: Context,
  kind: AgentAssetKind,
  name: string,
  level: "user" | "repository" | null,
  source: AgentAssetSource,
): RuntimeAssetState => {
  const toggleFile = claudeToggleFile(context.settings.paths, level);
  const decision = decide(context.settings.files, kind, name, source);
  const mcpOff = kind === "mcp_server" && context.settings.disabledMcpServers.includes(name);
  if (mcpOff && !decision?.off) {
    return {
      enabled: false,
      stateReason: "Claude's /mcp command turned this server off for this repository.",
      toggle: false,
      toggleReason: "Turn it on with /mcp in Claude.",
    };
  }
  if (decision?.off && decision.file.path !== toggleFile) {
    return {
      enabled: false,
      stateReason: `Turned off in ${decision.file.path}.`,
      toggle: false,
      toggleReason: `${decision.file.path} decides this state. Change it there.`,
    };
  }
  return {
    enabled: !decision?.off,
    stateReason: decision?.off ? `Turned off in ${decision.file.path}.` : null,
    toggle: toggleFile !== null,
    toggleReason: toggleFile ? null : "Open a workspace to change this setting.",
  };
};

const claudeSessionOverride = (context: Context, record: AgentAssetRecord) =>
  decideClaudeSessionMcpOverride(context.settings, record);

const setClaudeEnabled = (
  context: Context,
  record: Pick<AgentAssetRecord, "kind" | "name" | "level" | "source">,
  enabled: boolean,
) =>
  Effect.gen(function* () {
    const path = claudeToggleFile(context.settings.paths, record.level);
    if (!path) {
      return yield* new HostValidationError({
        field: "definition",
        message: "Open a workspace to change this setting.",
      });
    }
    let mcpOffMode: "denied" | "disabled_mcpjson" = "denied";
    if (!enabled && record.kind === "mcp_server" && record.source === "repository") {
      const shadowedStores = storesOf(context.locations, "claude", "mcp_server").filter(
        (store) => store.source === "user" || store.source === "local",
      );
      const entries = yield* Effect.forEach(shadowedStores, (store) => store.list(), {
        concurrency: "unbounded",
      });
      const sharesNameWithUserOrLocal = entries.flat().some((entry) => entry.name === record.name);
      if (!sharesNameWithUserOrLocal) {
        mcpOffMode = "disabled_mcpjson";
      }
    }
    const root = record.level === "repository" ? context.roots.repoRoot : null;
    yield* writeClaudeToggle(path, root, record, enabled, { mcpOffMode });
  });

/**
 * Claude CLI writes of `~/.claude.json`. The JSON goes in the argument list: Claude refuses JSON on
 * standard input inside a Claude session. `add-json` fails for a name that exists, so an edit
 * removes the entry first. When the add then fails, the writer adds the old entry again, so the
 * user keeps the server and its secret values.
 */
const claudeCliWriter =
  (runCli: ClaudeCliRunner, env: () => NodeJS.ProcessEnv) =>
  (scope: "user" | "local", roots: AgentAssetRoots): McpEntryWriter => {
    const cwd = scope === "local" ? (roots.repoRoot ?? roots.homeDir) : roots.homeDir;
    const add = (name: string, entry: JsonObject) =>
      runCli({ args: ["mcp", "add-json", name, JSON.stringify(entry), "-s", scope], cwd });
    const remove = (name: string) => runCli({ args: ["mcp", "remove", name, "-s", scope], cwd });
    const settings = denySettingsFiles(roots, env());
    return {
      put: ({ name, previousName, entry, previousEntry }) =>
        withDenyLifted(
          settings,
          [...new Set([name, previousName ?? name])],
          previousName === null || previousEntry === null
            ? add(name, entry)
            : remove(previousName).pipe(
                Effect.andThen(
                  add(name, entry).pipe(
                    Effect.catch((failure) =>
                      add(previousName, previousEntry).pipe(
                        Effect.mapError(
                          (cause) =>
                            new HostOperationError({
                              operation: "agentAssets.claude.mcp.restore",
                              message: `Claude removed ${previousName}, then could not add it again. Add it again with claude mcp add-json ${previousName} -s ${scope}.`,
                              cause,
                            }),
                        ),
                        Effect.andThen(Effect.fail(failure)),
                      ),
                    ),
                  ),
                ),
              ),
        ),
      remove,
    };
  };

type DenySettingsFile = { readonly path: string; readonly root: string | null };

const denySettingsFiles = (
  roots: AgentAssetRoots,
  env: NodeJS.ProcessEnv,
): ReadonlyArray<DenySettingsFile> => {
  const { claudeConfigDir } = resolveRuntimeAssetHomes(roots.homeDir, env);
  const paths = claudeSettingsPaths(claudeConfigDir, roots.repoRoot);
  return [
    { path: paths.user, root: null },
    ...[paths.project, paths.local].flatMap((path) =>
      path ? [{ path, root: roots.repoRoot }] : [],
    ),
  ];
};

/**
 * Claude refuses to add a server that a settings file denies, and a denied server is how
 * OpenDucktor turns a Claude server off. So the write takes the deny entries of `names` out, runs,
 * and then puts them back, also after a failure. The server keeps its off state, and an edit cannot
 * lose it.
 */
const withDenyLifted = <A>(
  files: ReadonlyArray<DenySettingsFile>,
  names: ReadonlyArray<string>,
  write: Effect.Effect<A, HostError>,
): Effect.Effect<A, HostError> =>
  Effect.gen(function* () {
    const lifted: Array<{ file: DenySettingsFile; entries: NativeValue[] }> = [];
    for (const file of files) {
      const current = yield* readAssetText(file.path);
      if (!current) continue;
      const json = yield* parseOrFix("settings", file.path, () =>
        parseJsonDocument(current.text, file.path),
      );
      const denied = readJsonPath(json, ["deniedMcpServers"]);
      const entries = Array.isArray(denied) ? denied.filter(isDenyOf(names)) : [];
      if (entries.length === 0) continue;
      yield* editSettings(file.path, file.root, (text, latest) => {
        const list = readJsonPath(latest, ["deniedMcpServers"]);
        const kept = (Array.isArray(list) ? list : []).filter((item) => !isDenyOf(names)(item));
        return editJsonDocument(text, ["deniedMcpServers"], kept.length > 0 ? kept : undefined);
      });
      lifted.push({ file, entries });
    }
    const result = yield* Effect.exit(write);
    for (const { file, entries } of lifted) {
      yield* editSettings(file.path, file.root, (text, latest) => {
        const list = readJsonPath(latest, ["deniedMcpServers"]);
        return editJsonDocument(
          text,
          ["deniedMcpServers"],
          [...(Array.isArray(list) ? list : []), ...entries],
        );
      });
    }
    return yield* result;
  });

const sourceOf = (native: string | undefined): AgentAssetSource | null => {
  const source = (native ?? "").toLowerCase();
  if (source.includes("plugin")) return "plugin";
  if (source.includes("claudeai")) return "cloud_connector";
  if (source.includes("policy") || source.includes("managed") || source.includes("enterprise")) {
    return "managed";
  }
  if (source.includes("built") || source.includes("bundled")) return "bundled";
  if (/user|project|local/.test(source)) return null;
  return "other";
};

const signInHint = (name: string) =>
  `Run \`claude mcp login ${name}\` in a terminal in the repository folder.`;

const subagentFolder = (level: AgentAssetLevel, path: string) =>
  ownStore(level, path, "claude", (base) =>
    createMarkdownAgentStore({ ...base, nameFrom: "frontmatter", model: CLAUDE_MODEL }),
  );

const MCP_TABLE = { codec: jsonConfigCodec, dialect: claudeMcpDialect };

/** The subagent folders and MCP tables of Claude. Without `mcpWriter`, a save writes the files. */
export const locateClaudeStores =
  (
    mcpWriter: ((scope: "user" | "local", roots: AgentAssetRoots) => McpEntryWriter) | undefined,
  ): RuntimeAssetBehavior<ClaudeSettings>["locate"] =>
  (roots, homes) => {
    const repo = roots.repoRoot;
    const user = [
      subagentFolder("user", join(homes.claudeConfigDir, "agents")),
      configTableStore("user", homes.claudeUserFile, "claude", ["mcpServers"], {
        ...MCP_TABLE,
        writer: mcpWriter?.("user", roots),
      }),
    ];
    if (!repo) return Effect.succeed({ found: null, stores: user });
    const sessionDir = roots.sessionDirectory ?? repo;
    return Effect.succeed({
      found: null,
      stores: [
        ...user,
        subagentFolder("repository", join(repo, ".claude", "agents")),
        configTableStore(
          "repository",
          join(sessionDir, ".mcp.json"),
          "claude",
          ["mcpServers"],
          MCP_TABLE,
        ),
        // Claude keeps the local scope MCP table in `~/.claude.json`.
        configTableStore(
          "repository",
          homes.claudeUserFile,
          "claude",
          ["projects", repo, "mcpServers"],
          { ...MCP_TABLE, writer: mcpWriter?.("local", roots) },
          "local",
        ),
      ],
    });
  };

const createClaudeBehavior = (
  runtime: ClaudeAssetRuntime,
  queryFactory: ClaudeAssetQueryFactory | undefined,
  mcpWriter: (scope: "user" | "local", roots: AgentAssetRoots) => McpEntryWriter,
): RuntimeAssetBehavior<ClaudeSettings> => ({
  runtimeKind: "claude",
  locate: locateClaudeStores(mcpWriter),
  readSettings: ({ roots, homes }) =>
    Effect.gen(function* () {
      const repo = roots.repoRoot;
      const projectRoot = roots.sessionDirectory ?? repo;
      const paths = claudeSettingsPaths(homes.claudeConfigDir, repo, projectRoot);
      const user = yield* readSettingsFile("user", paths.user);
      if (!repo || !paths.project || !paths.local) {
        return { files: [user], disabledMcpServers: [], paths };
      }
      const [project, local, userFile] = yield* Effect.all(
        [
          readSettingsFile("project", paths.project),
          readSettingsFile("local", paths.local),
          readSettingsFile("user", homes.claudeUserFile),
        ],
        { concurrency: "unbounded" },
      );
      const files = [user, project, local];
      const disabledMcpServers = stringList(
        readJsonPath(userFile.json, ["projects", repo, "disabledMcpServers"]),
      );
      return { files, disabledMcpServers, paths };
    }),
  state: (context, store, entry) =>
    stateOf(context, store.kind, entry.name, store.level, store.source),
  rank: (context, { kind, name, level, source }) => {
    if (source === "managed") return 10;
    if (source === "plugin" || source === "bundled" || source === "cloud_connector") return 0;
    if (kind === "skill") return level === "user" ? 3 : 2;
    if (kind === "mcp_server" && source === "local") return 4;
    if (
      kind === "mcp_server" &&
      source === "repository" &&
      decideMcp(context.settings.files, name, source)?.kind === "disabled_mcpjson"
    ) {
      // `disabledMcpjsonServers` disables only `.mcp.json` and lets a `user` copy win if present.
      return 1;
    }
    return level === "repository" ? 3 : 2;
  },
  extras: (context, fileRecords, { catalog, sessionMcp }) =>
    Effect.gen(function* () {
      if (!catalog || sessionMcp) return [];
      const native = yield* readClaudeNativeAssets(
        runtime,
        context.roots.sessionDirectory ?? context.roots.repoRoot ?? context.roots.homeDir,
        queryFactory,
      );
      const filePaths = new Set(fileRecords.map((record) => record.path));
      const records: AgentAssetRecord[] = [];
      const add = (
        kind: AgentAssetKind,
        name: string,
        nativeSource: string | undefined,
        label: string | null,
        path: string | null,
      ) => {
        const source = sourceOf(nativeSource);
        if (source === null || (path && filePaths.has(path))) return;
        const canToggle =
          source !== "cloud_connector" && !(kind === "mcp_server" && source === "managed");
        const state = stateOf(context, kind, name, "user", source);
        records.push(
          apiRecord({
            runtimeKind: "claude",
            kind,
            name,
            description: null,
            source,
            sourceLabel: label,
            path,
            level: source === "cloud_connector" || source === "bundled" ? null : "user",
            enabled: state.enabled,
            stateReason: state.stateReason,
            toggleReason: canToggle && state.toggle ? null : NO_RUNTIME_TOGGLE,
          }),
        );
      };
      for (const skill of native.skills) {
        add(
          "skill",
          skill.name,
          skill.source,
          skill.pluginName ?? skill.pluginId ?? null,
          skill.path ?? null,
        );
      }
      for (const agent of native.agents) {
        add("subagent", agent.agentType, agent.source, agent.pluginId ?? null, agent.path ?? null);
      }
      for (const server of native.mcpServers) {
        add("mcp_server", server.name, server.source ?? server.scope, server.source ?? null, null);
      }
      return records;
    }),
  setEnabled: setClaudeEnabled,
  sessionOverride: claudeSessionOverride,
  mcpConnections: (roots) =>
    readClaudeMcpConnections(
      runtime,
      roots.sessionDirectory ?? roots.repoRoot ?? roots.homeDir,
      queryFactory,
    ).pipe(
      Effect.map((servers) =>
        servers.map((server): RuntimeMcpConnection => ({
          name: server.name,
          state: mapClaudeMcpConnectionState(server.status),
          error: server.status === "failed" ? (server.error ?? "Claude reports no reason.") : null,
          signIn:
            server.status === "needs-auth"
              ? { via: "cli", instructions: signInHint(server.name) }
              : null,
        })),
      ),
    ),
  startMcpSignIn: (_roots, serverName) =>
    Effect.fail(
      new HostValidationError({
        field: "serverName",
        message: `Claude has no sign-in call for other apps. ${signInHint(serverName)}`,
      }),
    ),
  nameRules: { mcp_server: ANY_CASE, subagent: LOWER_CASE, skill: LOWER_CASE },
  nativeFields: CLAUDE_NATIVE_FIELDS,
});

export const createClaudeAgentAssets = (input: {
  runtime: ClaudeAssetRuntime;
  queryFactory?: ClaudeAssetQueryFactory | undefined;
  runCli?: ClaudeCliRunner | undefined;
}) =>
  createRuntimeAgentAssetAdapter({
    behavior: createClaudeBehavior(
      input.runtime,
      input.queryFactory,
      claudeCliWriter(
        input.runCli ?? createClaudeCliRunner(input.runtime),
        () => input.runtime.processEnv,
      ),
    ),
    readEnv: Effect.succeed(input.runtime.processEnv),
  });
