import path from "node:path";
import { Effect } from "effect";
import {
  HostOperationError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import type { SystemCommandPort } from "../../ports/system-command-port";
import type { MacOpenInToolMetadata } from "./open-in-tool-catalog";

/** The system commands of an Open In launch. They take paths as separate arguments. */
export type OpenExternalUrlCommand = {
  program: string;
  args: string[];
};

export const bundleNameForApp = (appName: string): string =>
  appName.endsWith(".app") ? appName : `${appName}.app`;

export const candidateApplicationPaths = (
  appName: string,
  homeDirectory: () => string,
): string[] => {
  const bundleName = bundleNameForApp(appName);
  return [
    `/Applications/${bundleName}`,
    `/System/Applications/${bundleName}`,
    `/System/Applications/Utilities/${bundleName}`,
    `/System/Library/CoreServices/${bundleName}`,
    path.posix.join(homeDirectory(), "Applications", bundleName),
  ];
};

export const buildLaunchArgs = (
  metadata: MacOpenInToolMetadata,
  appPath: string,
  targetPath: string,
): string[] => {
  if (metadata.launchStrategy === "jetbrains") {
    return ["-na", appPath, "--args", targetPath];
  }

  return ["-a", appPath, targetPath];
};

export type FileCommand = { program: string; args: string[] };

/** The system command that opens a file with its default app or reveals it. Windows uses its shell API. */
const buildFileCommand = (
  platform: NodeJS.Platform,
  filePath: string,
  kind: "default_app" | "reveal",
): FileCommand => {
  switch (platform) {
    case "darwin":
      return { program: "open", args: kind === "reveal" ? ["-R", filePath] : [filePath] };
    case "linux":
      // Linux file managers do not all select a file, so reveal opens the folder of the file.
      return { program: "xdg-open", args: [kind === "reveal" ? path.dirname(filePath) : filePath] };
    default:
      throw new HostValidationError({
        message: `Opening files is not supported on ${platform}.`,
        details: { platform },
      });
  }
};

export const buildOpenExternalUrlCommand = (
  platform: NodeJS.Platform,
  url: string,
): OpenExternalUrlCommand => {
  switch (platform) {
    case "darwin":
      return { program: "open", args: [url] };
    case "linux":
      return { program: "xdg-open", args: [url] };
    default:
      throw new HostValidationError({
        message: `Opening external URLs is not supported on ${platform}.`,
        details: { platform },
      });
  }
};

/** Opens a file with its default app or reveals it with the system command of the platform. */
export const runFileCommand = (
  systemCommands: Pick<SystemCommandPort, "runCommandAllowFailure">,
  platform: NodeJS.Platform,
  filePath: string,
  kind: "default_app" | "reveal",
) =>
  Effect.gen(function* () {
    const command = yield* Effect.try({
      try: () => buildFileCommand(platform, filePath, kind),
      catch: (cause) =>
        cause instanceof HostValidationError
          ? cause
          : toHostOperationError(cause, "openInTools.buildFileCommand"),
    });
    const action = kind === "reveal" ? "reveal" : "open";
    const details = { filePath, platform, command: command.program, args: command.args };
    const result = yield* systemCommands
      .runCommandAllowFailure(command.program, command.args, { cwd: path.dirname(filePath) })
      .pipe(
        Effect.mapError(
          (error) =>
            new HostOperationError({
              operation: "openInTools.openFile",
              message: `Failed to ${action} ${filePath}: ${error.message}`,
              details,
              cause: error,
            }),
        ),
      );
    if (!result.ok)
      return yield* new HostOperationError({
        operation: "openInTools.openFile",
        message: `Failed to ${action} ${filePath}. Command ${command.program} exited unsuccessfully.`,
        details: { ...details, stderr: result.stderr },
      });
  });
