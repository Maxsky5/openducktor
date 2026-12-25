import { OPENDUCKTOR_DEV_INSTANCE_ENV } from "@openducktor/contracts";

/**
 * The variables that the composition reads before the login shell probe ends. The probe does not
 * change them. This interface has no `PATH` and no index signature, so TypeScript rejects it as the
 * environment of a child process.
 */
export interface StartupEnvironment {
  readonly npm_package_version: string | undefined;
  readonly OPENDUCKTOR_CONFIG_DIR: string | undefined;
  readonly [OPENDUCKTOR_DEV_INSTANCE_ENV]: string | undefined;
  readonly OPENDUCKTOR_AZURE_DEVOPS_CLIENT_ID: string | undefined;
  readonly OPENDUCKTOR_GITLAB_CLIENT_ID: string | undefined;
  readonly CLAUDE_CONFIG_DIR: string | undefined;
  readonly CODEX_HOME: string | undefined;
  readonly OPENCODE_CONFIG_DIR: string | undefined;
  readonly OPENCODE_DB: string | undefined;
  readonly XDG_CONFIG_HOME: string | undefined;
  readonly XDG_DATA_HOME: string | undefined;
}

/** The input of a read that needs only variables that the login shell probe does not change. */
export type StartupVariables = NodeJS.ProcessEnv | StartupEnvironment;

export const createStartupEnvironment = (
  env: NodeJS.ProcessEnv,
  configRoot: string,
): StartupEnvironment => ({
  npm_package_version: env.npm_package_version,
  OPENDUCKTOR_CONFIG_DIR: configRoot,
  [OPENDUCKTOR_DEV_INSTANCE_ENV]: env[OPENDUCKTOR_DEV_INSTANCE_ENV],
  OPENDUCKTOR_AZURE_DEVOPS_CLIENT_ID: env.OPENDUCKTOR_AZURE_DEVOPS_CLIENT_ID,
  OPENDUCKTOR_GITLAB_CLIENT_ID: env.OPENDUCKTOR_GITLAB_CLIENT_ID,
  CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR,
  CODEX_HOME: env.CODEX_HOME,
  OPENCODE_CONFIG_DIR: env.OPENCODE_CONFIG_DIR,
  OPENCODE_DB: env.OPENCODE_DB,
  XDG_CONFIG_HOME: env.XDG_CONFIG_HOME,
  XDG_DATA_HOME: env.XDG_DATA_HOME,
});
