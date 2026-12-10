import { join } from "node:path";
import type { AgentAssetKind, AgentAssetLevel, AgentAssetSource } from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import type { HostError } from "../../effect/host-errors";
import type { AgentAssetRecord, AgentAssetStore } from "../../ports/runtime-agent-asset-port";
import type { SessionMcpOverrideDecision } from "./runtime-agent-asset-adapter";
import { editAssetFile } from "./asset-files";
import { parseOrFix, readJsonSettings, strings, text } from "./asset-store-support";
import { editJsonDocument } from "./jsonc-edits";
import {
  type JsonObject,
  type NativeValue,
  parseJsonDocument,
  readJsonPath,
} from "./native-documents";

export type ClaudeSettingsPaths = {
  readonly user: string;
  readonly project: string | null;
  readonly local: string | null;
};

export const claudeSettingsPaths = (
  claudeConfigDir: string,
  repoRoot: string | null,
  projectRoot: string | null = repoRoot,
): ClaudeSettingsPaths => ({
  user: join(claudeConfigDir, "settings.json"),
  project: projectRoot ? join(projectRoot, ".claude", "settings.json") : null,
  local: repoRoot ? join(repoRoot, ".claude", "settings.local.json") : null,
});

export const claudeToggleFile = (
  paths: ClaudeSettingsPaths,
  level: AgentAssetLevel | null,
): string | null => (level === "repository" ? paths.local : paths.user);

export type SettingsFile = {
  readonly label: "user" | "project" | "local";
  readonly path: string;
  readonly json: JsonObject;
};

export const readSettingsFile = (label: SettingsFile["label"], path: string) =>
  readJsonSettings(path).pipe(Effect.map((json): SettingsFile => ({ label, path, json })));

export const stringList = (value: NativeValue | undefined): string[] => strings.parse(value);

const denyEntrySchema = z.object({ serverName: z.string() });
export const isDenyOf = (names: ReadonlyArray<string>) => (entry: NativeValue) => {
  const parsed = denyEntrySchema.safeParse(entry);
  return parsed.success && names.includes(parsed.data.serverName);
};

const agentRules = (name: string) => [`Agent(${name})`, `Task(${name})`];

export type ClaudeMcpOffDecision = {
  readonly file: SettingsFile;
  readonly kind: "denied" | "disabled_mcpjson";
};

export const decideMcp = (
  files: ReadonlyArray<SettingsFile>,
  name: string,
  source: AgentAssetSource,
): ClaudeMcpOffDecision | null => {
  let deniedFile: SettingsFile | null = null;
  let disabledMcpjsonFile: SettingsFile | null = null;
  for (const file of files) {
    const denied = readJsonPath(file.json, ["deniedMcpServers"]);
    if (Array.isArray(denied) && denied.some(isDenyOf([name]))) {
      deniedFile = file;
    }
    if (source === "repository" && stringList(file.json.disabledMcpjsonServers).includes(name)) {
      disabledMcpjsonFile = file;
    }
  }
  if (deniedFile) return { file: deniedFile, kind: "denied" };
  if (disabledMcpjsonFile) return { file: disabledMcpjsonFile, kind: "disabled_mcpjson" };
  return null;
};

type Decision = { readonly file: SettingsFile; readonly off: boolean } | null;

export const decide = (
  files: ReadonlyArray<SettingsFile>,
  kind: AgentAssetKind,
  name: string,
  source: AgentAssetSource = "repository",
): Decision => {
  if (kind === "mcp_server") {
    const mcp = decideMcp(files, name, source);
    return mcp ? { file: mcp.file, off: true } : null;
  }
  let decision: Decision = null;
  for (const file of files) {
    if (kind === "skill") {
      const value = text.parse(readJsonPath(file.json, ["skillOverrides", name]));
      if (value !== undefined) decision = { file, off: value === "off" };
    } else {
      const deny = stringList(readJsonPath(file.json, ["permissions", "deny"]));
      if (agentRules(name).some((rule) => deny.includes(rule))) decision = { file, off: true };
    }
  }
  return decision;
};

export const editSettings = (
  path: string,
  root: string | null,
  edit: (text: string, json: JsonObject) => string,
) =>
  editAssetFile(path, root, (text) =>
    parseOrFix("settings", path, () => edit(text, parseJsonDocument(text, path))),
  );

export const writeClaudeToggle = (
  path: string,
  root: string | null,
  asset: { readonly kind: AgentAssetKind; readonly name: string },
  enabled: boolean,
  options?: { readonly mcpOffMode?: "denied" | "disabled_mcpjson" },
): Effect.Effect<void, HostError> => {
  const { kind, name } = asset;
  return editSettings(path, root, (text, json) => {
    if (kind === "skill") {
      return editJsonDocument(text, ["skillOverrides", name], enabled ? undefined : "off");
    }
    if (kind === "subagent") {
      const deny = stringList(readJsonPath(json, ["permissions", "deny"])).filter(
        (rule) => !agentRules(name).includes(rule),
      );
      return editJsonDocument(
        text,
        ["permissions", "deny"],
        enabled ? (deny.length > 0 ? deny : undefined) : [...deny, `Agent(${name})`],
      );
    }
    if (!enabled && options?.mcpOffMode === "disabled_mcpjson") {
      const current = stringList(json.disabledMcpjsonServers);
      const nextList = current.includes(name) ? current : [...current, name];
      return editJsonDocument(text, ["disabledMcpjsonServers"], nextList);
    }
    const denied = readJsonPath(json, ["deniedMcpServers"]);
    const kept = (Array.isArray(denied) ? denied : []).filter((entry) => !isDenyOf([name])(entry));
    let next = editJsonDocument(
      text,
      ["deniedMcpServers"],
      enabled ? (kept.length > 0 ? kept : undefined) : [...kept, { serverName: name }],
    );
    if (enabled) {
      const disabledMcpjson = stringList(json.disabledMcpjsonServers);
      if (disabledMcpjson.includes(name)) {
        const rest = disabledMcpjson.filter((item) => item !== name);
        next = editJsonDocument(
          next,
          ["disabledMcpjsonServers"],
          rest.length > 0 ? rest : undefined,
        );
      }
    }
    return next;
  });
};

/**
 * Claude turns a skill, subagent, or MCP server off by its name, for every copy with that name.
 * A deleted copy clears that setting only when no other copy of Claude keeps the name.
 */
export const withClaudeOffStateCleared = (
  store: AgentAssetStore,
  paths: ClaudeSettingsPaths,
  others: ReadonlyArray<AgentAssetStore>,
): AgentAssetStore => ({
  ...store,
  remove: (entry) =>
    store.remove(entry).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const path = claudeToggleFile(paths, store.level);
          if (!path) return;
          const lists = yield* Effect.forEach(others, (other) => other.list(), {
            concurrency: "unbounded",
          });
          if (lists.flat().some((other) => other.name === entry.name)) return;
          const file = yield* readSettingsFile("user", path);
          if (!decide([file], store.kind, entry.name)?.off) return;
          yield* writeClaudeToggle(path, store.root, { kind: store.kind, name: entry.name }, true);
        }),
      ),
    ),
});

const claudeNonFileSourceLabel = (source: AgentAssetSource): string | null => {
  switch (source) {
    case "cloud_connector":
      return "Claude cloud connector";
    case "managed":
      return "Claude managed";
    case "plugin":
      return "Claude plugin";
    case "bundled":
      return "Claude bundled";
    default:
      return null;
  }
};

const claudeNonFileLockedReason = (source: AgentAssetSource): string => {
  const label = claudeNonFileSourceLabel(source);
  return label
    ? `${label} MCP servers cannot be toggled per session.`
    : "This Claude MCP server cannot be toggled per session.";
};

export const decideClaudeSessionMcpOverride = (
  settings: {
    readonly files: ReadonlyArray<SettingsFile>;
    readonly disabledMcpServers: ReadonlyArray<string>;
  },
  record: AgentAssetRecord,
): SessionMcpOverrideDecision => {
  if (record.origin !== "file") {
    return {
      lockedReason: claudeNonFileLockedReason(record.source),
      settingsAction: null,
      definition: null,
    };
  }
  const decision = decideMcp(settings.files, record.name, record.source);
  if (decision?.kind === "denied") {
    const lockedReason =
      record.source === "repository"
        ? "Blocked by deniedMcpServers in Claude settings. Toggle this server on and off in Agent assets (or remove it from deniedMcpServers) to allow per-session overrides."
        : "Blocked by deniedMcpServers in Claude settings. User and local Claude MCP servers cannot be enabled per session; turn it on in Agent assets.";
    return { lockedReason, settingsAction: "agent_assets", definition: null };
  }
  if (settings.disabledMcpServers.includes(record.name)) {
    return {
      lockedReason:
        "Disabled via Claude's /mcp command (disabledMcpServers). Claude cannot enable it per session without editing ~/.claude.json; run /mcp in Claude.",
      settingsAction: null,
      definition: null,
    };
  }
  if (decision?.kind === "disabled_mcpjson") {
    return { lockedReason: null, settingsAction: null, definition: record.entry.rawEntry ?? null };
  }
  return { lockedReason: null, settingsAction: null, definition: null };
};
