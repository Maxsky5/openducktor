import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { normalizeUserPathInput } from "@openducktor/path-support";
import { Effect } from "effect";
import { HostDependencyError, HostValidationError } from "../../effect/host-errors";
import { createKeyedSharedFlight } from "../../effect/shared-flight";
import { isExecutableCommandFile } from "../../infrastructure/process/process-command-resolution";
import type {
  SystemCommandPort,
  SystemCommandResolveOptions,
} from "../../ports/system-command-port";
import type {
  ResolvedTool,
  ToolDiscoveryDetails,
  ToolDiscoveryError,
  ToolDiscoveryId,
  ToolDiscoveryPort,
  ToolDiscoverySourceCategory,
} from "../../ports/tool-discovery-port";
import {
  DEFAULT_MACOS_APPLICATIONS_DIR,
  describeLocations,
  resolveUserPathForContext,
  TOOL_DISCOVERY_DESCRIPTORS,
  type ToolDiscoveryContext,
  type ToolDiscoveryDescriptor,
  type ToolDiscoveryPathOptions,
} from "./tool-discovery-descriptors";

export type { ToolDiscoveryPathOptions } from "./tool-discovery-descriptors";

const createToolDiscoveryContext = ({
  applicationsDir,
  bundledToolBinDirs,
  homeDir,
  platform,
  providedToolPaths,
}: ToolDiscoveryPathOptions = {}): ToolDiscoveryContext => ({
  applicationsDir: applicationsDir ?? DEFAULT_MACOS_APPLICATIONS_DIR,
  bundledToolBinDirs: bundledToolBinDirs ?? {},
  homeDir: homeDir ?? homedir(),
  platform: platform ?? process.platform,
  providedToolPaths: providedToolPaths ?? {},
});

const resolveCommand = (
  command: string,
  systemCommands: SystemCommandPort,
  options: SystemCommandResolveOptions,
) =>
  systemCommands
    .resolveCommandPath(command, options)
    .pipe(Effect.catchTag("HostPathAccessError", () => Effect.succeed(null)));

const savedToolPathError = (
  descriptor: ToolDiscoveryDescriptor,
  toolId: ToolDiscoveryId,
  problem: string,
) =>
  new HostValidationError({
    field: `agentRuntimes.${toolId}.executablePath`,
    message: `Saved ${descriptor.displayName} path ${problem}`,
  });

const resolveExplicitToolPathSource = ({
  context,
  env,
  displayLabel,
  invalidError,
  rawPath,
  sourceCategory,
  systemCommands,
}: {
  context: ToolDiscoveryContext;
  displayLabel: string;
  env: NodeJS.ProcessEnv;
  invalidError: (problem: string) => HostValidationError;
  rawPath: string;
  sourceCategory: ToolDiscoverySourceCategory;
  systemCommands: SystemCommandPort;
}) =>
  Effect.gen(function* () {
    const normalizedPath = normalizeUserPathInput(rawPath);
    if (!normalizedPath) {
      return yield* Effect.fail(invalidError("is empty"));
    }

    const resolvedPath = resolveUserPathForContext(normalizedPath, context);
    const resolved = yield* resolveCommand(resolvedPath, systemCommands, { env });
    if (resolved !== null) {
      return { displayLabel, path: resolved, sourceCategory } satisfies ResolvedTool;
    }

    return yield* Effect.fail(
      invalidError(`points to a missing or non-executable file: ${resolvedPath}`),
    );
  });

const missingToolError = (descriptor: ToolDiscoveryDescriptor, checked: readonly string[]) =>
  new HostDependencyError<ToolDiscoveryDetails>({
    dependency: descriptor.command,
    operation: "toolDiscovery.discoverTool",
    message: `${descriptor.command} not found. Checked ${checked.join(
      ", ",
    )}. ${descriptor.installHint}`,
  });

const missingRequiredSourceError = (
  descriptor: ToolDiscoveryDescriptor,
  checked: readonly string[],
  directories: readonly string[],
) =>
  new HostDependencyError<ToolDiscoveryDetails>({
    dependency: descriptor.command,
    operation: "toolDiscovery.discoverTool",
    message: `${descriptor.command} not found. Checked ${checked.join(", ")}. ${descriptor.installHint}`,
    details: { directories, requiredSource: true },
  });

const discoverToolPath = (
  toolId: ToolDiscoveryId,
  systemCommands: SystemCommandPort,
  env: NodeJS.ProcessEnv,
  options: ToolDiscoveryPathOptions,
) =>
  Effect.gen(function* () {
    const descriptor: ToolDiscoveryDescriptor = TOOL_DISCOVERY_DESCRIPTORS[toolId];
    const context = createToolDiscoveryContext(options);
    const checked: string[] = [];
    checked.push(descriptor.overrideVariable);
    const rawOverride = env[descriptor.overrideVariable];
    if (rawOverride !== undefined) {
      return yield* resolveExplicitToolPathSource({
        context,
        displayLabel: "Environment override",
        env,
        invalidError: (problem) =>
          new HostValidationError({
            field: descriptor.overrideVariable,
            message: `Configured ${descriptor.displayName} override ${descriptor.overrideVariable} ${problem}`,
          }),
        rawPath: rawOverride,
        sourceCategory: "environment_override",
        systemCommands,
      });
    }

    const rawProvidedPath = context.providedToolPaths[toolId];
    if (rawProvidedPath !== undefined) {
      checked.push(`provided ${toolId} path`);
      return yield* resolveExplicitToolPathSource({
        context,
        displayLabel: "Provided path",
        env,
        invalidError: (problem) =>
          new HostValidationError({
            field: `providedToolPaths.${toolId}`,
            message: `Provided ${descriptor.displayName} path for ${toolId} ${problem}`,
          }),
        rawPath: rawProvidedPath,
        sourceCategory: "provided_path",
        systemCommands,
      });
    }

    for (const source of descriptor.sources) {
      switch (source.kind) {
        case "candidateFiles": {
          const candidates = source.candidates(context);
          checked.push(`${source.label} (${describeLocations(candidates)})`);
          for (const candidate of candidates) {
            if (yield* isExecutableCommandFile(candidate, context.platform)) {
              return {
                displayLabel: source.label,
                path: candidate,
                sourceCategory: "system_path",
              } satisfies ResolvedTool;
            }
          }
          break;
        }

        case "searchDirectories": {
          const directories = source
            .directories(context)
            .filter((directory): directory is string => directory !== undefined)
            .map((directory) => resolveUserPathForContext(directory, context));
          if (directories.length === 0) {
            break;
          }
          checked.push(`${source.label} (${describeLocations(directories)})`);
          const resolved = yield* resolveCommand(descriptor.command, systemCommands, {
            env,
            searchPath: directories,
          });
          if (resolved !== null) {
            return {
              displayLabel: source.label,
              path: resolved,
              sourceCategory: "system_path",
            } satisfies ResolvedTool;
          }
          if (source.policy === "required") {
            return yield* Effect.fail(missingRequiredSourceError(descriptor, checked, directories));
          }
          break;
        }
      }
    }

    checked.push("PATH");
    const pathCommand = yield* resolveCommand(descriptor.command, systemCommands, { env });
    if (pathCommand !== null) {
      return {
        displayLabel: "System PATH",
        path: pathCommand,
        sourceCategory: "system_path",
      } satisfies ResolvedTool;
    }

    return yield* Effect.fail(missingToolError(descriptor, checked));
  });

export const createToolDiscoveryAdapter = ({
  readEnv = () => process.env,
  options = {},
  systemCommands,
}: {
  /** Reads the environment for each discovery, so it uses the latest user PATH. */
  readEnv?: () => NodeJS.ProcessEnv;
  options?: ToolDiscoveryPathOptions;
  systemCommands: SystemCommandPort;
}): ToolDiscoveryPort => {
  const cachedTools = new Map<ToolDiscoveryId, ResolvedTool>();
  const flight = createKeyedSharedFlight<ToolDiscoveryId, ResolvedTool, ToolDiscoveryError>();

  const resolveTool = (toolId: ToolDiscoveryId): Effect.Effect<ResolvedTool, ToolDiscoveryError> =>
    Effect.suspend(() => {
      const cachedTool = cachedTools.get(toolId);
      if (cachedTool !== undefined) {
        return Effect.succeed(cachedTool);
      }
      return flight.run(
        toolId,
        Effect.suspend(() => discoverToolPath(toolId, systemCommands, readEnv(), options)).pipe(
          Effect.tap((tool) =>
            Effect.sync(() => {
              cachedTools.set(toolId, tool);
            }),
          ),
        ),
      );
    });

  return {
    discoverTool(toolId) {
      return discoverToolPath(toolId, systemCommands, readEnv(), options);
    },
    resolveToolPath(toolId) {
      return resolveTool(toolId).pipe(Effect.map((resolvedTool) => resolvedTool.path));
    },
    validateToolPath(toolId, executablePath) {
      const descriptor = TOOL_DISCOVERY_DESCRIPTORS[toolId];
      const context = createToolDiscoveryContext(options);
      const normalizedPath = normalizeUserPathInput(executablePath);
      const resolvedPath = resolveUserPathForContext(normalizedPath, context);
      const pathApi = context.platform === "win32" ? win32 : posix;
      if (normalizedPath && !pathApi.isAbsolute(resolvedPath)) {
        return Effect.fail(
          savedToolPathError(descriptor, toolId, `"${resolvedPath}" must be absolute`),
        );
      }
      return resolveExplicitToolPathSource({
        context,
        displayLabel: "Saved path",
        env: readEnv(),
        invalidError: (problem) => savedToolPathError(descriptor, toolId, problem),
        rawPath: executablePath,
        sourceCategory: "provided_path",
        systemCommands,
      });
    },
  };
};
