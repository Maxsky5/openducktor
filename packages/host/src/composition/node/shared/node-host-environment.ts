import { Effect, Exit, Scope } from "effect";
import type { ReadEnvironment } from "../../../ports/user-environment-port";
import type { HostRuntimeDistribution } from "../../../adapters/runtimes/runtime-distribution";
import { createSystemCommandRunner } from "../../../adapters/system/system-command-runner";
import {
  createToolDiscoveryAdapter,
  type ToolDiscoveryPathOptions,
} from "../../../adapters/system/tool-discovery";
import {
  type OpenDucktorConfigDir,
  type OpenDucktorConfigDirScope,
  resolveOpenDucktorBaseDir,
} from "../../../config/openducktor-config-dir";
import {
  createStartupEnvironment,
  type StartupEnvironment,
} from "../../../config/startup-environment";
import {
  type CreateProcessEnvironmentInput,
  createProcessEnvironment,
  normalizeProcessEnvironment,
} from "../../../infrastructure/process/process-environment";
import { createUserEnvironment } from "../../../infrastructure/process/user-environment";
import type { SystemCommandPort } from "../../../ports/system-command-port";
import type { ToolDiscoveryId, ToolDiscoveryPort } from "../../../ports/tool-discovery-port";
import type {
  UserEnvironmentPort,
  UserEnvironmentResolution,
} from "../../../ports/user-environment-port";

/** The config folder and the environment of the host process. Both cores read them. */
export type NodeHostEnvironment = {
  configDir: OpenDucktorConfigDir;
  runtimeDistribution: HostRuntimeDistribution;
  userEnvironment: UserEnvironmentPort;
  readEnv: ReadEnvironment;
  /** The variables that a read can use before the login shell probe ends. */
  startupEnv: StartupEnvironment;
  /** Stops a login shell probe that still runs, and ends each read that waits for it. */
  stopPathProbe: () => Effect.Effect<void>;
};

/** The inputs of the environment and of the command tools of the host process. */
export type CreateNodeHostEnvironmentInput = {
  configDirScope: OpenDucktorConfigDirScope;
  runtimeDistribution: HostRuntimeDistribution;
} & Partial<{
  processEnv: NodeJS.ProcessEnv;
  processEnvironmentInput: CreateProcessEnvironmentInput;
  systemCommands: SystemCommandPort;
  toolDiscovery: ToolDiscoveryPort;
  providedToolPaths: Partial<Record<ToolDiscoveryId, string>>;
}>;

/**
 * Creates a command runner and a tool discovery. Each core of the host process gets its own pair,
 * so the cores share no service instance. Given test ports replace both.
 */
export const createNodeCommandTools = (
  input: Pick<
    CreateNodeHostEnvironmentInput,
    "systemCommands" | "toolDiscovery" | "providedToolPaths" | "runtimeDistribution"
  >,
  readEnv: ReadEnvironment,
) => {
  const systemCommands = input.systemCommands ?? createSystemCommandRunner({ readEnv });
  const bundledToolBinDirs =
    input.runtimeDistribution.mode === "artifact" && input.runtimeDistribution.bundledToolBinDirs
      ? input.runtimeDistribution.bundledToolBinDirs
      : undefined;
  const toolDiscoveryOptions: ToolDiscoveryPathOptions = {};
  if (input.providedToolPaths) {
    toolDiscoveryOptions.providedToolPaths = input.providedToolPaths;
  }
  if (bundledToolBinDirs) {
    toolDiscoveryOptions.bundledToolBinDirs = bundledToolBinDirs;
  }
  const toolDiscovery =
    input.toolDiscovery ??
    createToolDiscoveryAdapter({
      readEnv,
      options: toolDiscoveryOptions,
      systemCommands,
    });
  return { systemCommands, toolDiscovery };
};

/**
 * Creates the config folder and the environment of the host process, and starts the login shell
 * probe. It does not wait for the probe: only `readEnv` and `userEnvironment` do. Closing the scope
 * stops the probe.
 */
export const createNodeHostEnvironment = (
  input: CreateNodeHostEnvironmentInput,
  scope: Scope.Closeable,
) =>
  Effect.gen(function* () {
    const environment = yield* Effect.try({
      try: (): NodeHostEnvironment => {
        const { processEnv, processEnvironmentInput = {} } = input;
        const { baseEnv = process.env, platform = process.platform } = processEnvironmentInput;
        const hostEnv = processEnv ?? normalizeProcessEnvironment(baseEnv, platform);
        const configDir: OpenDucktorConfigDir = {
          root: resolveOpenDucktorBaseDir(input.configDirScope, hostEnv),
          scope: input.configDirScope,
        };
        const resolveEnvironment: Effect.Effect<UserEnvironmentResolution> = processEnv
          ? Effect.succeed({ environment: processEnv, error: null })
          : // Each run reads the login shell and builds a new environment.
            Effect.suspend(() => createProcessEnvironment(processEnvironmentInput));
        const userEnvironment = createUserEnvironment(
          resolveEnvironment.pipe(
            Effect.map((resolution) => ({
              ...resolution,
              environment: { ...resolution.environment, OPENDUCKTOR_CONFIG_DIR: configDir.root },
            })),
          ),
          scope,
        );
        return {
          configDir,
          runtimeDistribution: input.runtimeDistribution,
          userEnvironment,
          readEnv: userEnvironment.current.pipe(Effect.map(({ environment }) => environment)),
          startupEnv: createStartupEnvironment(hostEnv, configDir.root),
          stopPathProbe: () => Scope.close(scope, Exit.void),
        };
      },
      catch: (cause) => cause,
    });
    yield* Effect.forkIn(environment.userEnvironment.current, scope, { startImmediately: true });
    return environment;
  });
