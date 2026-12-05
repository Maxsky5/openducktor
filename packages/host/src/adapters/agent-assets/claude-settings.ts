import { join } from "node:path";
import type { AgentAssetKind, AgentAssetLevel } from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import type { HostError } from "../../effect/host-errors";
import type { AgentAssetStore } from "../../ports/runtime-agent-asset-port";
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
): ClaudeSettingsPaths => ({
  user: join(claudeConfigDir, "settings.json"),
  project: repoRoot ? join(repoRoot, ".claude", "settings.json") : null,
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

type Decision = { readonly file: SettingsFile; readonly off: boolean } | null;

export const decide = (
  files: ReadonlyArray<SettingsFile>,
  kind: AgentAssetKind,
  name: string,
): Decision => {
  let decision: Decision = null;
  for (const file of files) {
    if (kind === "skill") {
      const value = text.parse(readJsonPath(file.json, ["skillOverrides", name]));
      if (value !== undefined) decision = { file, off: value === "off" };
    } else if (kind === "subagent") {
      const deny = stringList(readJsonPath(file.json, ["permissions", "deny"]));
      if (agentRules(name).some((rule) => deny.includes(rule))) decision = { file, off: true };
    } else {
      const denied = readJsonPath(file.json, ["deniedMcpServers"]);
      const listed = Array.isArray(denied) && denied.some(isDenyOf([name]));
      if (listed || stringList(file.json.disabledMcpjsonServers).includes(name)) {
        decision = { file, off: true };
      }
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
    const denied = readJsonPath(json, ["deniedMcpServers"]);
    const kept = (Array.isArray(denied) ? denied : []).filter((entry) => !isDenyOf([name])(entry));
    let next = editJsonDocument(
      text,
      ["deniedMcpServers"],
      enabled ? (kept.length > 0 ? kept : undefined) : [...kept, { serverName: name }],
    );
    if (enabled && stringList(json.disabledMcpjsonServers).includes(name)) {
      const rest = stringList(json.disabledMcpjsonServers).filter((item) => item !== name);
      next = editJsonDocument(next, ["disabledMcpjsonServers"], rest);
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
