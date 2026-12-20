import { access, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  SYSTEM_OPEN_IN_TOOL_KINDS,
  type SystemOpenInToolId,
  type SystemOpenInToolInfo,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  type HostDependencyErrorAggregate,
  HostOperationError,
  type HostOperationErrorAggregate,
  type HostPathAccessErrorAggregate,
  type HostPathNotFoundErrorAggregate,
  HostValidationError,
  toHostOperationError,
  toHostPathStatError,
} from "../../effect/host-errors";
import type { OpenInToolsPort } from "../../ports/open-in-tools-port";
import type { SystemCommandPort } from "../../ports/system-command-port";
import { createSystemCommandRunner } from "../system/system-command-runner";
import { resolveMacOsAppIconDataUrl } from "./macos-open-in-icons";
import {
  bundleNameForApp,
  buildFileCommand,
  buildLaunchArgs,
  buildOpenExternalUrlCommand,
  candidateApplicationPaths,
} from "./open-in-launch-commands";
import {
  COMMAND_OPEN_IN_TOOL_CATALOG,
  type CommandOpenInToolMetadata,
  commandMetadataForTool,
  MAC_OPEN_IN_TOOL_CATALOG,
  type MacOpenInToolMetadata,
  macMetadataForTool,
} from "./open-in-tool-catalog";

export type CreateOpenInToolsAdapterInput = {
  platform?: NodeJS.Platform;
  pathExists?: (inputPath: string) => Effect.Effect<boolean, HostPathAccessErrorAggregate>;
  pathIsDirectory?: (inputPath: string) => Effect.Effect<boolean, HostPathAccessErrorAggregate>;
  pathIsFile?: (inputPath: string) => Effect.Effect<boolean, HostPathAccessErrorAggregate>;
  homeDirectory?: () => string;
  realpathFn?: (
    inputPath: string,
  ) => Effect.Effect<string, HostPathAccessErrorAggregate | HostPathNotFoundErrorAggregate>;
  systemCommands?: Pick<SystemCommandPort, "resolveCommandPath" | "runCommandAllowFailure">;
  /** Opens a URL or a file through the Windows shell API, which reports a failure. */
  shellOpenOnWindows?: (
    target: string,
  ) => Effect.Effect<void, HostDependencyErrorAggregate | HostOperationErrorAggregate>;
};

type RunOpenInCommand = Pick<SystemCommandPort, "runCommandAllowFailure">["runCommandAllowFailure"];

const defaultPathExists = (inputPath: string) =>
  Effect.tryPromise({
    try: () => access(inputPath),
    catch: (cause) => toHostPathStatError(cause, "openInTools.pathExists", inputPath),
  }).pipe(
    Effect.as(true),
    Effect.catchTag("HostPathNotFoundError", () => Effect.succeed(false)),
  );

const defaultPathIsDirectory = (inputPath: string) =>
  Effect.tryPromise({
    try: () => stat(inputPath),
    catch: (cause) => toHostPathStatError(cause, "openInTools.pathIsDirectory", inputPath),
  }).pipe(
    Effect.map((metadata) => metadata.isDirectory()),
    Effect.catchTag("HostPathNotFoundError", () => Effect.succeed(false)),
  );

const defaultPathIsFile = (inputPath: string) =>
  Effect.tryPromise({
    try: () => stat(inputPath),
    catch: (cause) => toHostPathStatError(cause, "openInTools.pathIsFile", inputPath),
  }).pipe(
    Effect.map((metadata) => metadata.isFile()),
    Effect.catchTag("HostPathNotFoundError", () => Effect.succeed(false)),
  );

export const createOpenInToolsAdapter = ({
  platform = process.platform,
  pathExists = defaultPathExists,
  pathIsDirectory = defaultPathIsDirectory,
  pathIsFile = defaultPathIsFile,
  homeDirectory = homedir,
  systemCommands = createSystemCommandRunner({ platform }),
  shellOpenOnWindows,
  realpathFn = (inputPath) =>
    Effect.tryPromise({
      try: () => realpath(inputPath),
      catch: (cause) => toHostPathStatError(cause, "openInTools.realpath", inputPath),
    }),
}: CreateOpenInToolsAdapterInput = {}): OpenInToolsPort => {
  const runOpenInCommand: RunOpenInCommand = (command, args, options) =>
    systemCommands.runCommandAllowFailure(command, args, options);
  const runRequiredOpenInCommand = (program: string, args: string[], options?: { cwd?: string }) =>
    runOpenInCommand(program, args, options).pipe(
      Effect.mapError((cause) =>
        toHostOperationError(cause, "openInTools.runCommand", { program, args, cwd: options?.cwd }),
      ),
      Effect.flatMap((result) =>
        result.ok
          ? Effect.succeed(result)
          : Effect.fail(
              new HostOperationError({
                operation: "openInTools.runCommand",
                message: `Command ${program} exited unsuccessfully.`,
                details: { program, args, cwd: options?.cwd, stderr: result.stderr },
              }),
            ),
      ),
    );
  const supportedCommandMetadata = () =>
    COMMAND_OPEN_IN_TOOL_CATALOG.filter((metadata) => metadata.platforms.includes(platform));
  const resolveCommandPath = (command: string) => systemCommands.resolveCommandPath(command);
  const resolveCommandTool = (metadata: CommandOpenInToolMetadata) =>
    Effect.gen(function* () {
      for (const command of metadata.commands) {
        const resolvedCommand = yield* resolveCommandPath(command);
        if (resolvedCommand) {
          return {
            metadata,
            command,
            resolvedCommand,
          };
        }
      }
      return null;
    });
  const resolveCommandToolOrFail = (toolId: SystemOpenInToolId) =>
    Effect.gen(function* () {
      const metadata = yield* Effect.try({
        try: () => commandMetadataForTool(toolId, platform),
        catch: (cause) =>
          cause instanceof HostValidationError
            ? cause
            : toHostOperationError(cause, "openInTools.commandMetadataForTool"),
      });
      const resolved = yield* resolveCommandTool(metadata);
      if (!resolved) {
        return yield* Effect.fail(
          new HostValidationError({
            field: "toolId",
            message: `${metadata.label} is not installed or is no longer discoverable on ${platform}.`,
            details: { toolId, platform, commands: metadata.commands },
          }),
        );
      }
      return resolved;
    });
  const openWithCommandTool = (
    metadata: CommandOpenInToolMetadata,
    command: string,
    resolvedCommand: string,
    targetPath: string,
    cwd: string,
  ) =>
    Effect.gen(function* () {
      const args = metadata.args?.(targetPath, command) ?? [targetPath];
      const details = {
        platform,
        toolId: metadata.id,
        targetPath,
        command,
        resolvedCommand,
        args,
      };
      const result = yield* systemCommands
        .runCommandAllowFailure(resolvedCommand, args, { cwd })
        .pipe(
          Effect.mapError(
            (error) =>
              new HostOperationError({
                operation: "openInTools.openInTool",
                message: `Failed to open ${targetPath} in ${metadata.label}: ${error.message}`,
                details,
                cause: error,
              }),
          ),
        );
      if (!result.ok && metadata.allowNonZeroExit !== true) {
        return yield* Effect.fail(
          new HostOperationError({
            operation: "openInTools.openInTool",
            message: `Failed to open ${targetPath} in ${metadata.label}. Command ${command} exited unsuccessfully.`,
            details: { ...details, stderr: result.stderr },
          }),
        );
      }
    });
  const resolveDirectApplicationPathByName = (
    appName: string,
  ): Effect.Effect<string | null, HostPathAccessErrorAggregate> =>
    Effect.gen(function* () {
      for (const candidate of candidateApplicationPaths(appName, homeDirectory)) {
        if (yield* pathExists(candidate)) {
          return candidate;
        }
      }

      return null;
    });
  const resolveApplicationPathWithSpotlight = (
    appName: string,
  ): Effect.Effect<string | null, HostOperationErrorAggregate | HostPathAccessErrorAggregate> =>
    Effect.gen(function* () {
      const bundleName = bundleNameForApp(appName);
      const output = yield* runRequiredOpenInCommand("mdfind", ["-name", bundleName]);

      for (const line of output.stdout.split(/\r?\n/)) {
        const candidate = line.trim();
        if (
          candidate.length > 0 &&
          candidate.toLowerCase().endsWith(".app") &&
          (yield* pathIsDirectory(candidate))
        ) {
          return candidate;
        }
      }

      return null;
    });

  const resolveApplicationPath = (
    metadata: MacOpenInToolMetadata,
  ): Effect.Effect<string | null, HostOperationErrorAggregate | HostPathAccessErrorAggregate> =>
    Effect.gen(function* () {
      for (const appName of metadata.appNames) {
        const appPath = yield* resolveDirectApplicationPathByName(appName);
        if (appPath) {
          return appPath;
        }
      }

      for (const appName of metadata.appNames) {
        const appPath = yield* resolveApplicationPathWithSpotlight(appName);
        if (appPath) {
          return appPath;
        }
      }

      return null;
    });

  const buildToolInfo = (
    metadata: MacOpenInToolMetadata,
    appPath: string,
  ): Effect.Effect<
    SystemOpenInToolInfo,
    HostOperationErrorAggregate | HostPathAccessErrorAggregate
  > =>
    Effect.gen(function* () {
      const iconDataUrl = yield* resolveMacOsAppIconDataUrl({
        appLabel: metadata.label,
        appPath,
        pathExists,
        runCommand: runOpenInCommand,
      });
      return {
        toolId: metadata.id,
        iconDataUrl,
      };
    });

  const resolveDiscoveredTool = (
    metadata: MacOpenInToolMetadata,
  ): Effect.Effect<
    SystemOpenInToolInfo | null,
    HostOperationErrorAggregate | HostPathAccessErrorAggregate
  > =>
    Effect.gen(function* () {
      const appPath = yield* resolveApplicationPath(metadata);
      if (!appPath) {
        return null;
      }
      return yield* buildToolInfo(metadata, appPath);
    });

  /** Opens a directory, or a file in an editor, in a detected tool. */
  const openInTool = (targetPath: string, toolId: SystemOpenInToolId, cwd: string) =>
    Effect.gen(function* () {
      if (platform !== "darwin") {
        const { metadata, command, resolvedCommand } = yield* resolveCommandToolOrFail(toolId);
        yield* openWithCommandTool(metadata, command, resolvedCommand, targetPath, cwd);
        return;
      }

      const metadata = yield* Effect.try({
        try: () => macMetadataForTool(toolId),
        catch: (cause) =>
          cause instanceof HostValidationError
            ? cause
            : toHostOperationError(cause, "openInTools.macMetadataForTool"),
      });
      const appPath = yield* resolveApplicationPath(metadata);
      if (!appPath) {
        return yield* Effect.fail(
          new HostValidationError({
            field: "toolId",
            message: `${metadata.label} is not installed or is no longer discoverable on this Mac.`,
            details: { toolId },
          }),
        );
      }

      yield* runRequiredOpenInCommand("open", buildLaunchArgs(metadata, appPath, targetPath)).pipe(
        Effect.mapError(
          (error) =>
            new HostOperationError({
              operation: "openInTools.openInTool",
              message: `Failed to open ${targetPath} in ${metadata.label}: ${error.message}`,
              details: { targetPath, toolId, appPath },
              cause: error,
            }),
        ),
      );
    });

  return {
    canonicalizePath(inputPath) {
      return realpathFn(inputPath);
    },
    isDirectory(directoryPath) {
      return pathIsDirectory(directoryPath);
    },
    isFile(filePath) {
      return pathIsFile(filePath);
    },
    discoverOpenInTools() {
      return Effect.gen(function* () {
        if (platform === "darwin") {
          const discoveredTools = yield* Effect.forEach(
            MAC_OPEN_IN_TOOL_CATALOG,
            resolveDiscoveredTool,
            {
              concurrency: "unbounded",
            },
          );
          return discoveredTools.filter((tool): tool is SystemOpenInToolInfo => tool !== null);
        }

        const commandMetadata = supportedCommandMetadata();
        if (commandMetadata.length === 0) {
          return yield* Effect.fail(
            new HostValidationError({
              message: `Open In tool discovery is not supported on ${platform}.`,
              details: { platform },
            }),
          );
        }

        const discoveredTools = yield* Effect.forEach(commandMetadata, resolveCommandTool, {
          concurrency: "unbounded",
        });
        return discoveredTools
          .filter(
            (
              tool,
            ): tool is {
              metadata: CommandOpenInToolMetadata;
              command: string;
              resolvedCommand: string;
            } => tool !== null,
          )
          .map(({ metadata }) => ({ toolId: metadata.id, iconDataUrl: null }));
      });
    },
    openDirectoryInTool(directoryPath, toolId) {
      return openInTool(directoryPath, toolId, directoryPath);
    },
    openFile(filePath, target) {
      return Effect.gen(function* () {
        const folder = path.dirname(filePath);
        if (target.kind === "tool") {
          const kind = SYSTEM_OPEN_IN_TOOL_KINDS[target.toolId];
          if (kind === "file_manager")
            return yield* new HostValidationError({
              field: "target",
              message: "Use reveal to show a file in a file manager.",
            });
          // A terminal must never get a file path, because it can run the file as a script.
          return yield* kind === "terminal"
            ? openInTool(folder, target.toolId, folder)
            : openInTool(filePath, target.toolId, folder);
        }
        if (platform === "win32" && target.kind === "default_app") {
          if (!shellOpenOnWindows)
            return yield* new HostValidationError({
              message: "Opening files on Windows needs the native shell opener.",
            });
          return yield* shellOpenOnWindows(filePath).pipe(
            Effect.mapError(
              (error) =>
                new HostOperationError({
                  operation: "openInTools.openFile",
                  message: `Failed to open ${filePath} with its default app: ${error.message}`,
                  details: { filePath, platform },
                  cause: error,
                }),
            ),
          );
        }
        const command = yield* Effect.try({
          try: () => buildFileCommand(platform, filePath, target.kind),
          catch: (cause) =>
            cause instanceof HostValidationError
              ? cause
              : toHostOperationError(cause, "openInTools.buildFileCommand"),
        });
        const action = target.kind === "reveal" ? "reveal" : "open";
        const result = yield* systemCommands
          .runCommandAllowFailure(command.program, command.args, { cwd: folder })
          .pipe(
            Effect.mapError(
              (error) =>
                new HostOperationError({
                  operation: "openInTools.openFile",
                  message: `Failed to ${action} ${filePath}: ${error.message}`,
                  details: { filePath, platform, command: command.program },
                  cause: error,
                }),
            ),
          );
        if (!result.ok && command.allowNonZeroExit !== true)
          return yield* new HostOperationError({
            operation: "openInTools.openFile",
            message: `Failed to ${action} ${filePath}. Command ${command.program} exited unsuccessfully.`,
            details: {
              filePath,
              platform,
              command: command.program,
              args: command.args,
              stderr: result.stderr,
            },
          });
      });
    },
    openExternalUrl(url) {
      return Effect.gen(function* () {
        // `explorer.exe` exits with code 1 also after it opens the URL, so it cannot report a failure.
        if (platform === "win32") {
          if (!shellOpenOnWindows)
            return yield* new HostValidationError({
              message: "Opening external URLs on Windows needs the native URL opener.",
            });
          return yield* shellOpenOnWindows(url);
        }
        const command = yield* Effect.try({
          try: () => buildOpenExternalUrlCommand(platform, url),
          catch: (cause) => toHostOperationError(cause, "openInTools.buildOpenExternalUrlCommand"),
        });
        const result = yield* systemCommands
          .runCommandAllowFailure(command.program, command.args)
          .pipe(
            Effect.mapError((cause) =>
              toHostOperationError(cause, "openInTools.openExternalUrl", {
                url,
                platform,
                command: command.program,
              }),
            ),
            Effect.mapError(
              (error) =>
                new HostOperationError({
                  operation: "openInTools.openExternalUrl",
                  message: `Failed to open URL in the system browser: ${error.message}`,
                  details: { url, platform, command: command.program },
                  cause: error,
                }),
            ),
          );
        if (!result.ok) {
          return yield* Effect.fail(
            new HostOperationError({
              operation: "openInTools.openExternalUrl",
              message: "Failed to open URL in the system browser. Command exited unsuccessfully.",
              details: {
                url,
                platform,
                command: command.program,
                args: command.args,
                stderr: result.stderr,
              },
            }),
          );
        }
      });
    },
  };
};
