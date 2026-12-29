import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { hostname } from "node:os";
import { Effect } from "effect";
import { hasErrorCode } from "../filesystem/filesystem-error-code";
import { HostOperationError } from "../../effect/host-errors";
import path from "node:path";
import {
  isRuntimeProfileConfiguredAndEnabled,
  type RuntimeKind,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import {
  resolveClaudeConfigDirectory,
  resolveCodexHomeDirectory,
  resolveOpenCodeDataDirectory,
  resolveOpenCodeDatabaseSetting,
} from "../../domain/runtimes/runtime-directories";
import { buildProfileNonSecretLaunch } from "../../domain/runtimes/runtime-profile-launch-fields";
import { toPublicUsageSource, type UsageSourceLocation } from "../../ports/usage-index-port";

export { toPublicUsageSource, type UsageSourceLocation };

/** The native history folders of each runtime. */
export type UsageLocations = {
  /** The Claude Code `projects` folder. */
  claude: string;
  /** The Codex `sessions` and `archived_sessions` folders. */
  codex: readonly string[];
  /** The OpenCode data folder, and the database file when `OPENCODE_DB` names one. */
  opencode: { directory: string; databaseFile: string | null };
  /** The Antigravity CLI conversation folder. The CLI reads no variable that moves it. */
  antigravity: string;
};

/** The ID that the usage index stores for a history folder, or for the target of its links. */
const usageSourceId = async (runtimeKind: RuntimeKind, folder: string): Promise<string> => {
  const resolved = path.resolve(folder);
  const canonicalPath = await realpath(resolved).catch(() => resolved);
  return createHash("sha256")
    .update(`${runtimeKind}\u0000${canonicalPath}`)
    .digest("hex")
    .slice(0, 16);
};

/**
 * The native history folders of each runtime, with the variables that each runtime reads:
 * `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and for OpenCode `XDG_DATA_HOME` and `OPENCODE_DB`.
 */
export const resolveUsageLocations = (env: NodeJS.ProcessEnv, homeDir: string): UsageLocations => {
  const claudeHome = resolveClaudeConfigDirectory(env, homeDir, path.join);
  const codexHome = resolveCodexHomeDirectory(env, homeDir, path.join);
  const openCodeDirectory = resolveOpenCodeDataDirectory(env, homeDir, path.join);
  const openCodeDatabase = resolveOpenCodeDatabaseSetting(env);
  return {
    claude: path.join(claudeHome, "projects"),
    codex: [path.join(codexHome, "sessions"), path.join(codexHome, "archived_sessions")],
    opencode: {
      directory: openCodeDirectory,
      // An in-memory database keeps no history. The data folder can still hold earlier files.
      databaseFile:
        openCodeDatabase === null || openCodeDatabase === ":memory:"
          ? null
          : path.resolve(openCodeDirectory, openCodeDatabase),
    },
    antigravity: path.join(homeDir, ".gemini", "antigravity-cli", "conversations"),
  };
};

const usageSourceOf = (
  env: NodeJS.ProcessEnv,
  homeDir: string,
  profile: RuntimeProfileSettings,
) => {
  const { runtimeKind } = profile;
  const runtimeProfileNames = [profile.name];
  const locations = resolveUsageLocations(buildProfileNonSecretLaunch(env, profile).env, homeDir);
  switch (runtimeKind) {
    case "claude":
      return {
        canonicalTarget: locations.claude,
        runtimeKind,
        runtimeProfileNames,
        projectsDirectory: locations.claude,
      } as const;
    case "codex":
      return {
        canonicalTarget: path.dirname(locations.codex[0] ?? ""),
        runtimeKind,
        runtimeProfileNames,
        sessionDirectories: locations.codex,
      } as const;
    case "opencode": {
      const { directory, databaseFile } = locations.opencode;
      return {
        canonicalTarget: databaseFile ?? directory,
        runtimeKind,
        runtimeProfileNames,
        directory,
        databaseFile,
      } as const;
    }
    case "antigravity":
      return {
        canonicalTarget: locations.antigravity,
        runtimeKind,
        runtimeProfileNames,
        conversationsDirectory: locations.antigravity,
      } as const;
  }
};

const configuredUsageSources = (
  env: NodeJS.ProcessEnv,
  homeDir: string,
  profiles: readonly RuntimeProfileSettings[],
) =>
  profiles
    .filter(isRuntimeProfileConfiguredAndEnabled)
    .map((profile) => usageSourceOf(env, homeDir, profile));

/**
 * Resolves one usage source per distinct history folder across enabled and configured profiles.
 * Profiles sharing a folder merge into one source with all of their names. Canonicalizes folders
 * asynchronously with `fs/promises.realpath` so host command handlers do not block the event loop.
 */
export const resolveUsageSourcesAsync = async (
  env: NodeJS.ProcessEnv,
  homeDir: string,
  profiles: readonly RuntimeProfileSettings[],
): Promise<UsageSourceLocation[]> => {
  const resolved = await Promise.all(
    configuredUsageSources(env, homeDir, profiles).map(async ({ canonicalTarget, ...source }) => ({
      ...source,
      id: await usageSourceId(source.runtimeKind, canonicalTarget),
    })),
  );
  const sources = new Map<string, UsageSourceLocation>();
  for (const source of resolved) {
    const first = sources.get(source.id) ?? source;
    const names = new Set([...first.runtimeProfileNames, ...source.runtimeProfileNames]);
    sources.set(source.id, { ...first, runtimeProfileNames: [...names] });
  }
  return [...sources.values()];
};

/** Compare physical histories only for a multi-runner read. The server sees no paths or file metadata. */
export const usageHistoryKeys = (
  env: NodeJS.ProcessEnv,
  homeDir: string,
  profiles: readonly RuntimeProfileSettings[],
) =>
  Effect.tryPromise({
    try: async () => {
      const keys = new Map<string, string>();
      for (const { runtimeKind, canonicalTarget } of configuredUsageSources(
        env,
        homeDir,
        profiles,
      )) {
        const id = await usageSourceId(runtimeKind, canonicalTarget);
        if (keys.has(id)) continue;
        try {
          const { dev, ino, birthtimeNs } = await stat(canonicalTarget, { bigint: true });
          const key = createHash("sha256")
            .update([hostname(), runtimeKind, dev, ino, birthtimeNs].join("\0"))
            .digest("hex");
          keys.set(id, key);
        } catch (cause) {
          // A runtime that has not recorded a session may have no history folder yet.
          if (!hasErrorCode(cause, "ENOENT")) throw cause;
        }
      }
      return Array.from(keys, ([id, key]) => ({ id, key }));
    },
    catch: (cause) =>
      new HostOperationError({
        operation: "usage.histories",
        message: "Cannot identify usage histories. Check access to the runtime history folders.",
        cause,
      }),
  });
