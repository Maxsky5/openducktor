import { homedir, tmpdir, userInfo } from "node:os";
import path from "node:path";
import { OPENDUCKTOR_CONFIG_DIR_NAMES } from "@openducktor/contracts";
import {
  normalizePathSeparators,
  normalizeUserPathInput,
  resolveNormalizedUserPath,
} from "@openducktor/path-support";
import { HostResourceError, HostValidationError } from "../effect/host-errors";
import { isSameConfigDirectory } from "./config-directory-identity";
import type { StartupVariables } from "./startup-environment";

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
// and child processes of host code do not run that entry point, so they cannot select it.
let productionConfigDirAdmitted = false;

// The account record gives the real home when a test or script changes HOME.
const productionConfigDirs = (): string[] => {
  const homeRoot = defaultOpenDucktorConfigDir("production");
  const accountRoot = path.join(userInfo().homedir, OPENDUCKTOR_CONFIG_DIR_NAMES.production);
  return homeRoot === accountRoot ? [homeRoot] : [homeRoot, accountRoot];
};

/** Refuses the production directory, or an alias of it, in a process that no entry point admitted. */
export const assertConfigRootAdmitted = (root: string): void => {
  if (productionConfigDirAdmitted) return;
  const productionRoot = productionConfigDirs().find((candidate) =>
    isSameConfigDirectory(root, candidate),
  );
  if (productionRoot === undefined) return;
  throw new HostValidationError({
    field: OPENDUCKTOR_CONFIG_DIR_ENV,
    message: `OpenDucktor refused the production config directory ${productionRoot}. Set ${OPENDUCKTOR_CONFIG_DIR_ENV} to a separate directory. Tests get one from the test preload, so run bun test from a folder that has a bunfig.toml. To use the production directory in development, stop the production host and rerun with ${ALLOW_PRODUCTION_CONFIG_FLAG}.`,
  });
};

export const resolveOpenDucktorBaseDir = (
  scope: OpenDucktorConfigDirScope,
  env: StartupVariables = process.env,
): string => {
  const envDir = env[OPENDUCKTOR_CONFIG_DIR_ENV];
  const root =
    envDir !== undefined
      ? resolveRequiredUserPath(envDir, {
          message: "OPENDUCKTOR_CONFIG_DIR is set but empty; provide a valid directory path",
          field: OPENDUCKTOR_CONFIG_DIR_ENV,
        })
      : scope === "test"
        ? path.join(tmpdir(), `openducktor-test-${process.pid}`)
        : defaultOpenDucktorConfigDir(scope);
  assertConfigRootAdmitted(root);
  return root;
};

/**
 * Admits the config directory of an app or CLI entry point. The production scope, or a development
 * start with `--allow-production-config`, lets this process select the production directory. Any other
 * start fails at once when it selects that directory.
 */
export const admitConfigDirScope = (
  scope: OpenDucktorConfigDirScope,
  allowProductionConfig: boolean,
  env: NodeJS.ProcessEnv = process.env,
): void => {
  if (scope === "production" || allowProductionConfig) productionConfigDirAdmitted = true;
  resolveOpenDucktorBaseDir(scope, env);
};
