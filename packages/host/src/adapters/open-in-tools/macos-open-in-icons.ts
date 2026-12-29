import { randomUUID } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import {
  HostOperationError,
  type HostOperationErrorAggregate,
  type HostPathAccessErrorAggregate,
} from "../../effect/host-errors";
import type {
  SystemCommandRunOptions,
  SystemCommandRunResult,
} from "../../ports/system-command-port";
import { iconsetRepresentationScore } from "./macos-open-in-iconset";

type ResolveMacOsAppIconInput = {
  appPath: string;
  pathExists: (inputPath: string) => Effect.Effect<boolean, HostPathAccessErrorAggregate>;
  runCommand: RunOpenInCommand;
};

type RunOpenInCommand = (
  command: string,
  args: string[],
  options?: SystemCommandRunOptions,
) => Effect.Effect<SystemCommandRunResult, HostOperationErrorAggregate>;

const iconFileName = (value: string): string => (value.endsWith(".icns") ? value : `${value}.icns`);

/** Every caller treats a failure as a missing icon, so the error has no details. */
const runIconCommand = (runCommand: RunOpenInCommand, program: string, args: string[]) =>
  runCommand(program, args).pipe(
    Effect.filterOrFail(
      (result) => result.ok,
      () =>
        new HostOperationError({
          operation: "openInTools.icon",
          message: `Command ${program} exited unsuccessfully.`,
        }),
    ),
  );

const removePath = (targetPath: string, recursive = false) =>
  Effect.tryPromise(() => rm(targetPath, { force: true, recursive })).pipe(Effect.ignore);

const readBundleIconFile = ({
  appPath,
  pathExists,
  runCommand,
}: ResolveMacOsAppIconInput): Effect.Effect<string | null, HostPathAccessErrorAggregate> =>
  Effect.gen(function* () {
    const infoPlistPath = path.posix.join(appPath, "Contents", "Info.plist");
    if (!(yield* pathExists(infoPlistPath))) {
      return null;
    }

    const output = yield* runIconCommand(runCommand, "defaults", [
      "read",
      infoPlistPath,
      "CFBundleIconFile",
    ]).pipe(Effect.catch(() => Effect.succeed(null)));
    const iconName = output?.stdout.trim();
    return iconName ? iconFileName(iconName) : null;
  });

const resolveMetadataIconFile = ({
  appPath,
  runCommand,
}: Pick<ResolveMacOsAppIconInput, "appPath" | "runCommand">): Effect.Effect<string | null> =>
  Effect.gen(function* () {
    const output = yield* runIconCommand(runCommand, "mdls", [
      "-name",
      "kMDItemIconFile",
      "-raw",
      appPath,
    ]).pipe(Effect.catch(() => Effect.succeed(null)));
    const iconName = output?.stdout.trim();
    if (!iconName || iconName === "(null)") {
      return null;
    }

    return iconFileName(iconName);
  });

const findFirstResourceIcon = (resourcesPath: string): Effect.Effect<string | null> =>
  Effect.gen(function* () {
    const entries = yield* Effect.tryPromise(() => readdir(resourcesPath)).pipe(
      Effect.catch(() => Effect.succeed([])),
    );
    return entries.find((entry) => path.extname(entry).toLowerCase() === ".icns") ?? null;
  });

const resolveAppIconPath = ({
  appPath,
  pathExists,
  runCommand,
}: ResolveMacOsAppIconInput): Effect.Effect<string | null, HostPathAccessErrorAggregate> =>
  Effect.gen(function* () {
    if (!(yield* pathExists(appPath))) {
      return null;
    }

    const resourcesPath = path.posix.join(appPath, "Contents", "Resources");
    const bundleIconFile = yield* readBundleIconFile({ appPath, pathExists, runCommand });
    const metadataIconFile = bundleIconFile
      ? null
      : yield* resolveMetadataIconFile({ appPath, runCommand });
    const iconFile =
      bundleIconFile ?? metadataIconFile ?? (yield* findFirstResourceIcon(resourcesPath));
    if (!iconFile) {
      return null;
    }

    const iconPath = path.posix.join(resourcesPath, iconFile);
    return (yield* pathExists(iconPath)) ? iconPath : null;
  });

const tempIconOutputPath = (extension: string): string =>
  path.join(tmpdir(), `openducktor-open-in-icon-${randomUUID()}.${extension}`);

type IconsetRepresentation = {
  path: string;
  score: number;
};

const resolveBestIconsetRepresentation = (iconsetDirectory: string): Effect.Effect<string | null> =>
  Effect.gen(function* () {
    const entries = yield* Effect.tryPromise(() => readdir(iconsetDirectory)).pipe(
      Effect.catch(() => Effect.succeed([])),
    );
    let bestMatch: IconsetRepresentation | null = null;

    for (const entry of entries) {
      const score = iconsetRepresentationScore(entry);
      if (score === null) {
        continue;
      }

      if (!bestMatch || score > bestMatch.score) {
        bestMatch = {
          path: path.join(iconsetDirectory, entry),
          score,
        };
      }
    }

    return bestMatch?.path ?? null;
  });

const extractBestPngFromIconset = ({
  iconPath,
  runCommand,
}: Pick<ResolveMacOsAppIconInput, "runCommand"> & {
  iconPath: string;
}): Effect.Effect<Buffer | null> => {
  const iconsetDirectory = tempIconOutputPath("iconset");

  return Effect.gen(function* () {
    yield* runIconCommand(runCommand, "iconutil", [
      "-c",
      "iconset",
      iconPath,
      "-o",
      iconsetDirectory,
    ]);
    const bestIconPath = yield* resolveBestIconsetRepresentation(iconsetDirectory);
    return bestIconPath ? yield* Effect.tryPromise(() => readFile(bestIconPath)) : null;
  }).pipe(
    Effect.catch(() => Effect.succeed(null)),
    Effect.ensuring(removePath(iconsetDirectory, true)),
  );
};

const convertIconToPng = ({
  iconPath,
  runCommand,
}: Pick<ResolveMacOsAppIconInput, "runCommand"> & {
  iconPath: string;
}): Effect.Effect<Buffer | null> => {
  const outputPath = tempIconOutputPath("png");

  return Effect.gen(function* () {
    yield* runIconCommand(runCommand, "sips", [
      "-s",
      "format",
      "png",
      "-Z",
      "256",
      iconPath,
      "--out",
      outputPath,
    ]);
    return yield* Effect.tryPromise(() => readFile(outputPath));
  }).pipe(
    Effect.catch(() => Effect.succeed(null)),
    Effect.ensuring(removePath(outputPath)),
  );
};

const iconBytesToDataUrl = (bytes: Buffer): string | null => {
  if (bytes.length === 0) {
    return null;
  }

  return `data:image/png;base64,${bytes.toString("base64")}`;
};

export const resolveMacOsAppIconDataUrl = (
  input: ResolveMacOsAppIconInput,
): Effect.Effect<string | null, HostPathAccessErrorAggregate> =>
  Effect.gen(function* () {
    const iconPath = yield* resolveAppIconPath(input);
    if (!iconPath) {
      return null;
    }

    const iconsetBytes = yield* extractBestPngFromIconset({ ...input, iconPath });
    const bytes = iconsetBytes ?? (yield* convertIconToPng({ ...input, iconPath }));
    return bytes ? iconBytesToDataUrl(bytes) : null;
  });
