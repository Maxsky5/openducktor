import { OPENDUCKTOR_DEV_INSTANCE_ENV } from "@openducktor/contracts";

/**
 * The variables that the composition reads without a process start. The login shell probe does not
 * change them. This interface has no `PATH` and no index signature, so TypeScript rejects it as the
 * environment of a child process.
 */
export interface StartupEnvironment {
  readonly npm_package_version: string | undefined;
  readonly OPENDUCKTOR_CONFIG_DIR: string | undefined;
  readonly [OPENDUCKTOR_DEV_INSTANCE_ENV]: string | undefined;
  readonly OPENDUCKTOR_AZURE_DEVOPS_CLIENT_ID: string | undefined;
  readonly OPENDUCKTOR_GITLAB_CLIENT_ID: string | undefined;
  readonly OPENCODE_CONFIG_DIR: string | undefined;
  readonly XDG_CONFIG_HOME: string | undefined;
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
  OPENCODE_CONFIG_DIR: env.OPENCODE_CONFIG_DIR,
  XDG_CONFIG_HOME: env.XDG_CONFIG_HOME,
});
