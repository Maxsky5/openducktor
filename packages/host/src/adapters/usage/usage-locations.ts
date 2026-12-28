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

const canonicalFolderAsync = async (folder: string): Promise<string> => {
  const resolved = path.resolve(folder);
  try {
    return await realpath(resolved);
  } catch {
    return resolved;
  }
};

const hashUsageSourceId = (runtimeKind: RuntimeKind, canonicalPath: string): string =>
  createHash("sha256").update(`${runtimeKind}\u0000${canonicalPath}`).digest("hex").slice(0, 16);

const usageSourceIdOfAsync = async (runtimeKind: RuntimeKind, folder: string): Promise<string> =>
  hashUsageSourceId(runtimeKind, await canonicalFolderAsync(folder));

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

type UsageSourceDraft = {
  readonly profileName: string;
  readonly runtimeKind: RuntimeKind;
  readonly canonicalTarget: string;
  readonly toLocation: (id: string) => UsageSourceLocation;
};

const draftForRuntime = (
  runtimeKind: RuntimeKind,
  locations: UsageLocations,
  profileName: string,
): UsageSourceDraft => {
  switch (runtimeKind) {
    case "claude":
      return {
        profileName,
        runtimeKind,
        canonicalTarget: locations.claude,
        toLocation: (id) => ({
          id,
          runtimeKind,
          runtimeProfileNames: [profileName],
          projectsDirectory: locations.claude,
        }),
      };
    case "codex":
      return {
        profileName,
        runtimeKind,
        canonicalTarget: path.dirname(locations.codex[0] ?? ""),
        toLocation: (id) => ({
          id,
          runtimeKind,
          runtimeProfileNames: [profileName],
          sessionDirectories: locations.codex,
        }),
      };
    case "opencode":
      return {
        profileName,
        runtimeKind,
        canonicalTarget: locations.opencode.databaseFile ?? locations.opencode.directory,
        toLocation: (id) => ({
          id,
          runtimeKind,
          runtimeProfileNames: [profileName],
          directory: locations.opencode.directory,
          databaseFile: locations.opencode.databaseFile,
        }),
      };
    case "antigravity":
      return {
        profileName,
        runtimeKind,
        canonicalTarget: locations.antigravity,
        toLocation: (id) => ({
          id,
          runtimeKind,
          runtimeProfileNames: [profileName],
          conversationsDirectory: locations.antigravity,
        }),
      };
  }
};

const locationsForProfile = (
  env: NodeJS.ProcessEnv,
  homeDir: string,
  profile: RuntimeProfileSettings,
): UsageLocations => resolveUsageLocations(buildProfileNonSecretLaunch(env, profile).env, homeDir);

const mergeUsageSourceEntries = (
  entries: ReadonlyArray<{ readonly location: UsageSourceLocation; readonly profileName: string }>,
): UsageSourceLocation[] => {
  const sourcesById = new Map<string, { location: UsageSourceLocation; names: string[] }>();
  for (const { location, profileName } of entries) {
    const existing = sourcesById.get(location.id);
    if (existing) {
      if (!existing.names.includes(profileName)) {
        existing.names.push(profileName);
      }
      continue;
    }
    sourcesById.set(location.id, { location, names: [profileName] });
  }
  return [...sourcesById.values()].map(({ location, names }) => ({
    ...location,
    runtimeProfileNames: names,
  }));
};

const configuredUsageSources = (
  env: NodeJS.ProcessEnv,
  homeDir: string,
  profiles: readonly RuntimeProfileSettings[],
) =>
  profiles
    .filter(isRuntimeProfileConfiguredAndEnabled)
    .map((profile) =>
      draftForRuntime(
        profile.runtimeKind,
        locationsForProfile(env, homeDir, profile),
        profile.name,
      ),
    );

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
  const drafts = configuredUsageSources(env, homeDir, profiles);
  const resolved = await Promise.all(
    drafts.map(async (draft) => ({
      profileName: draft.profileName,
      location: draft.toLocation(
        await usageSourceIdOfAsync(draft.runtimeKind, draft.canonicalTarget),
      ),
    })),
  );
  return mergeUsageSourceEntries(resolved);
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
        const id = await usageSourceIdOfAsync(runtimeKind, canonicalTarget);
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
