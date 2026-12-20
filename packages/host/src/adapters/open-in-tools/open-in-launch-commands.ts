import path from "node:path";
import { HostValidationError } from "../../effect/host-errors";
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

export type FileCommand = { program: string; args: string[]; allowNonZeroExit?: boolean };

/** The system command that opens a file with its default app or reveals it, except on Windows. */
export const buildFileCommand = (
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
    case "win32":
      // `explorer.exe` exits with code 1 also after it shows the file, so it cannot report a failure.
      return { program: "explorer.exe", args: ["/select,", filePath], allowNonZeroExit: true };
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
