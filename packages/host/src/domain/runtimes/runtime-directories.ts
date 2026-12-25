import type { StartupVariables } from "../../config/startup-environment";

type PathJoin = (...parts: string[]) => string;

const trimmedValue = (value: string | undefined): string | null => value?.trim() || null;

const readTrimmedEnvValue = (env: NodeJS.ProcessEnv, name: string): string | null =>
  trimmedValue(env[name]);

export const readClaudeConfigDirOverride = (env: NodeJS.ProcessEnv): string | null =>
  readTrimmedEnvValue(env, "CLAUDE_CONFIG_DIR");

export const resolveClaudeConfigDirectory = (
  env: NodeJS.ProcessEnv,
  homeDir: string,
  join: PathJoin,
): string => readClaudeConfigDirOverride(env) ?? join(homeDir, ".claude");

export const resolveClaudeUserFile = (
  env: NodeJS.ProcessEnv,
  homeDir: string,
  join: PathJoin,
): string => {
  const override = readClaudeConfigDirOverride(env);
  // Claude keeps `.claude.json` beside a custom config folder, and in the home folder by default.
  return override ? join(override, ".claude.json") : join(homeDir, ".claude.json");
};

export const resolveCodexHomeDirectory = (
  env: NodeJS.ProcessEnv,
  homeDir: string,
  join: PathJoin,
): string => readTrimmedEnvValue(env, "CODEX_HOME") ?? join(homeDir, ".codex");

export const resolveOpenCodeConfigDirectory = (
  env: StartupVariables,
  homeDir: string,
  join: PathJoin,
): string =>
  trimmedValue(env.OPENCODE_CONFIG_DIR) ??
  join(trimmedValue(env.XDG_CONFIG_HOME) ?? join(homeDir, ".config"), "opencode");

export const resolveOpenCodeDataDirectory = (
  env: NodeJS.ProcessEnv,
  homeDir: string,
  join: PathJoin,
): string =>
  join(readTrimmedEnvValue(env, "XDG_DATA_HOME") ?? join(homeDir, ".local", "share"), "opencode");

export const resolveOpenCodeDatabaseSetting = (env: NodeJS.ProcessEnv): string | null =>
  readTrimmedEnvValue(env, "OPENCODE_DB");
