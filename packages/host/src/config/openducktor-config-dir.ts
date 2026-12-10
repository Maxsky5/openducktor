import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { OPENDUCKTOR_CONFIG_DIR_NAMES } from "@openducktor/contracts";
import {
  normalizePathSeparators,
  normalizeUserPathInput,
  resolveNormalizedUserPath,
} from "@openducktor/path-support";
import { HostResourceError, HostValidationError } from "../effect/host-errors";
import { isSameConfigDirectory } from "./config-directory-identity";

const OPENDUCKTOR_CONFIG_DIR_ENV = "OPENDUCKTOR_CONFIG_DIR";
export const ALLOW_PRODUCTION_CONFIG_FLAG = "--allow-production-config";

export type OpenDucktorConfigDirScope = "dev" | "production" | "test";
export type OpenDucktorConfigDir = Readonly<{
  root: string;
  scope: OpenDucktorConfigDirScope;
}>;

const resolveHomeDirectory = (): string => {
  const home = homedir();
  if (home.trim().length > 0) {
    return home;
  }

  throw new HostResourceError({
    message: "Unable to resolve user home directory",
    resource: "user-home-directory",
    operation: "openducktor.resolve-config-dir",
  });
};

const resolveRequiredUserPath = (
  rawPath: string,
  emptyPath: { field: string; message: string },
): string => {
  const normalized = normalizeUserPathInput(rawPath);
  if (!normalized) {
    throw new HostValidationError(emptyPath);
  }

  return resolveNormalizedUserPath(normalized, {
    resolveHomeDir: resolveHomeDirectory,
    joinHomePath: (homeDir, relativePath) => path.join(homeDir, relativePath),
  });
};

export const resolveUserPath = (rawPath: string): string =>
  resolveRequiredUserPath(rawPath, {
    message: "Path is empty; provide a valid path",
    field: "path",
  });

export const displayUserPath = (absolutePath: string, homeDir: string = homedir()): string => {
  if (homeDir.trim().length === 0) {
    return absolutePath;
  }

  const relative = path.relative(homeDir, absolutePath);
  const isOutsideHome =
    relative.length === 0 ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative);
  if (isOutsideHome) {
    return absolutePath;
  }

  return `~/${normalizePathSeparators(relative)}`;
};

/** The default directory of a scope when OPENDUCKTOR_CONFIG_DIR is not set. */
export const defaultOpenDucktorConfigDir = (scope: "dev" | "production"): string =>
  path.join(resolveHomeDirectory(), OPENDUCKTOR_CONFIG_DIR_NAMES[scope]);

// Only the entry point of the installed app or CLI sets it, in its own process. Tests, scripts,
// and child processes do not run that entry point, so they cannot open the production directory.
let productionConfigDirAllowed = false;

const assertProductionConfigDirAllowed = (root: string): void => {
  if (productionConfigDirAllowed) return;
  const productionRoot = defaultOpenDucktorConfigDir("production");
  if (!isSameConfigDirectory(root, productionRoot)) return;
  throw new HostValidationError({
    field: OPENDUCKTOR_CONFIG_DIR_ENV,
    message: `Refused the production config directory ${productionRoot}. Only the installed OpenDucktor app and CLI can open it. Set ${OPENDUCKTOR_CONFIG_DIR_ENV} to a separate directory. Run bun test from a folder that has a bunfig.toml, so that the test preload sets it.`,
  });
};

const resolveSelectedBaseDir = (
  scope: OpenDucktorConfigDirScope,
  env: NodeJS.ProcessEnv,
): string => {
  const envDir = env[OPENDUCKTOR_CONFIG_DIR_ENV];
  if (envDir !== undefined) {
    return resolveRequiredUserPath(envDir, {
      message: "OPENDUCKTOR_CONFIG_DIR is set but empty; provide a valid directory path",
      field: OPENDUCKTOR_CONFIG_DIR_ENV,
    });
  }

  if (scope === "test") {
    return path.join(tmpdir(), `openducktor-test-${process.pid}`);
  }

  return defaultOpenDucktorConfigDir(scope);
};

export const resolveOpenDucktorBaseDir = (
  scope: OpenDucktorConfigDirScope,
  env: NodeJS.ProcessEnv = process.env,
): string => {
  const root = resolveSelectedBaseDir(scope, env);
  assertProductionConfigDirAllowed(root);
  return root;
};

export const assertDevelopmentConfigAllowed = (
  scope: OpenDucktorConfigDirScope,
  allowProductionConfig: boolean,
  env: NodeJS.ProcessEnv = process.env,
): void => {
  if (scope !== "dev" || allowProductionConfig) return;
  const productionRoot = defaultOpenDucktorConfigDir("production");
  const selectedRoot = resolveSelectedBaseDir(scope, env);
  if (isSameConfigDirectory(selectedRoot, productionRoot)) {
    throw new HostValidationError({
      field: OPENDUCKTOR_CONFIG_DIR_ENV,
      message: `Development startup refused the production config directory ${productionRoot}. Set ${OPENDUCKTOR_CONFIG_DIR_ENV} to a separate directory or stop the production host and rerun with ${ALLOW_PRODUCTION_CONFIG_FLAG}.`,
    });
  }
};

/**
 * Checks the config directory of an app or CLI entry point. The production scope, or an
 * acknowledged development start, lets this process open the production directory.
 */
export const admitConfigDirScope = (
  scope: OpenDucktorConfigDirScope,
  allowProductionConfig: boolean,
  env: NodeJS.ProcessEnv = process.env,
): void => {
  assertDevelopmentConfigAllowed(scope, allowProductionConfig, env);
  if (scope === "production" || allowProductionConfig) productionConfigDirAllowed = true;
};
