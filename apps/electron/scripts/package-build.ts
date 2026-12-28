import type { Dirent } from "node:fs";
import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runCommand } from "@openducktor/build-tools";
import { Effect } from "effect";
import { runElectronEffect } from "../src/effect/electron-boundary";
import {
  ElectronOperationError,
  type ElectronOperationErrorAggregate,
  ElectronValidationError,
  type ElectronValidationErrorAggregate,
  electronOperationFailure,
  errorMessage,
  nodeErrorCode,
} from "../src/effect/electron-errors";
import {
  defaultElectronUpdateChannel,
  electronBuilderPlatformFlags,
  getRequiredUpdateMetadataLabel,
  isCompanionReleaseArtifact,
  isInstallableReleaseArtifact,
  isReleaseArtifact,
  isUpdateMetadataArtifact,
  localElectronPackageTargets,
} from "./electron-release-artifacts";
import {
  assertMatchingElectronReleaseHost,
  detectHostReleaseArch,
  detectHostReleasePlatform,
  type ElectronReleaseArch,
  type ElectronReleasePlatform,
} from "./electron-release-targets";
import { verifyPackagedFffFileSearchEffect } from "./verify-electron-fff-package";

type ElectronPackageBuildOptions = {
  arch: ElectronReleaseArch;
  electronPackageDirectory: string;
  outputDirectory: string;
  platform: ElectronReleasePlatform;
  releaseVersion?: string | undefined;
  signed: boolean;
  stageReleaseArtifacts: boolean;
};

type ElectronReleaseVersionMetadata = {
  desktopVersion: string | null;
  releaseVersion: string | null;
  updateChannel: string;
};

const releaseVersionPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

type ElectronPackageCommandErrorDetails = {
  readonly command: readonly [string, ...string[]];
  readonly cwd: string;
  readonly label: string;
};

export const resolveElectronReleaseVersionMetadata = (
  releaseVersion: string | undefined,
): ElectronReleaseVersionMetadata => {
  const version = releaseVersion?.trim();
  if (!version) {
    return {
      desktopVersion: null,
      releaseVersion: null,
      updateChannel: defaultElectronUpdateChannel,
    };
  }

  const match = releaseVersionPattern.exec(version);
  if (!match) {
    throw new ElectronValidationError({
      operation: "electron.package.parse-release-version",
      message: "Expected --release-version to be a semver version like 0.4.3 or 0.4.3-beta.1.",
      field: "releaseVersion",
      details: { releaseVersion },
    });
  }

  const desktopVersion = `${match[1]}.${match[2]}.${match[3]}`;
  const prerelease = match[4];
  return {
    desktopVersion,
    releaseVersion: version,
    updateChannel: prerelease?.split(".")[0] ?? defaultElectronUpdateChannel,
  };
};

export const resolveElectronBuildEnv = (
  releaseVersion: string | undefined,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv => {
  const metadata = resolveElectronReleaseVersionMetadata(releaseVersion);
  if (!metadata.releaseVersion) {
    return env;
  }

  return {
    ...env,
    ODT_APP_VERSION: metadata.releaseVersion,
  };
};

export const resolveElectronBuilderArgs = ({
  arch,
  platform,
  releaseVersion,
  signed,
  stageReleaseArtifacts,
}: Pick<
  ElectronPackageBuildOptions,
  "arch" | "platform" | "releaseVersion" | "signed" | "stageReleaseArtifacts"
>): string[] => {
  const releaseMetadata = resolveElectronReleaseVersionMetadata(releaseVersion);
  const args = [
    "--config",
    "electron-builder.yml",
    electronBuilderPlatformFlags[platform],
    ...(stageReleaseArtifacts ? [] : localElectronPackageTargets[platform]),
    `--${arch}`,
    "--publish",
    "never",
  ];

  if (releaseMetadata.updateChannel !== defaultElectronUpdateChannel) {
    args.push(`-c.publish.channel=${releaseMetadata.updateChannel}`);
  }

  if (
    releaseMetadata.releaseVersion &&
    releaseMetadata.desktopVersion &&
    releaseMetadata.releaseVersion !== releaseMetadata.desktopVersion
  ) {
    args.push(
      `-c.extraMetadata.version=${releaseMetadata.releaseVersion}`,
      `-c.extraMetadata.shortVersion=${releaseMetadata.desktopVersion}`,
      `-c.extraMetadata.shortVersionWindows=${releaseMetadata.desktopVersion}.0`,
      `-c.mac.bundleShortVersion=${releaseMetadata.desktopVersion}`,
      `-c.mac.bundleVersion=${releaseMetadata.desktopVersion}`,
    );
  }

  if (signed && platform === "macos") {
    // Stop the build when no signing identity exists, instead of an unsigned app.
    args.push("-c.forceCodeSigning=true");
  }

  if (signed && !stageReleaseArtifacts && platform === "macos") {
    // A local package needs only a stable identity. Each secure timestamp is one
    // network request per signed file, and notarization requires the timestamp.
    args.push("-c.mac.notarize=false", "-c.mac.timestamp=none");
  }

  if (!signed && platform === "macos") {
    // Match development signing so macOS can authorize native notifications.
    args.push("-c.mac.notarize=false", "-c.mac.identity=-", "-c.mac.hardenedRuntime=false");
  }

  if (!signed && platform === "windows") {
    args.push("-c.win.signExecutable=false");
  }

  if (!stageReleaseArtifacts && platform === "macos") {
    args.push("-c.dmg.writeUpdateInfo=false");
  }

  return args;
};

export const resolveElectronBuilderEnv = (
  signed: boolean,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv => {
  const builderEnv = { ...env };

  if (signed) {
    return builderEnv;
  }

  builderEnv.CSC_IDENTITY_AUTO_DISCOVERY = "false";
  delete builderEnv.CSC_LINK;
  delete builderEnv.CSC_KEY_PASSWORD;
  delete builderEnv.CSC_NAME;
  delete builderEnv.APPLE_ID;
  delete builderEnv.APPLE_APP_SPECIFIC_PASSWORD;
  delete builderEnv.APPLE_TEAM_ID;

  return builderEnv;
};

const readReleaseDirectoryEntriesEffect = (
  releaseDirectory: string,
): Effect.Effect<Dirent<string>[], ElectronOperationError> =>
  Effect.tryPromise({
    try: () => readdir(releaseDirectory, { withFileTypes: true }),
    catch: (cause) =>
      new ElectronOperationError({
        operation: "electron.package.read-release-directory",
        message:
          nodeErrorCode(cause) === "ENOENT"
            ? `Electron release directory is missing: ${releaseDirectory}`
            : errorMessage(cause),
        path: releaseDirectory,
        cause,
      }),
  });

export const collectReleaseArtifactsEffect = ({
  outputDirectory,
  platform,
  releaseDirectory,
  updateChannel = defaultElectronUpdateChannel,
}: {
  outputDirectory: string;
  platform: ElectronReleasePlatform;
  releaseDirectory: string;
  updateChannel?: string;
}): Effect.Effect<string[], ElectronOperationErrorAggregate> =>
  Effect.gen(function* () {
    const entries = yield* readReleaseDirectoryEntriesEffect(releaseDirectory);
    yield* Effect.tryPromise({
      try: () => rm(outputDirectory, { force: true, recursive: true }),
      catch: electronOperationFailure("electron.package.clean-artifact-output", outputDirectory),
    });
    yield* Effect.tryPromise({
      try: () => mkdir(outputDirectory, { recursive: true }),
      catch: electronOperationFailure("electron.package.create-artifact-output", outputDirectory),
    });

    const artifactEntries = entries.filter(
      (entry) => entry.isFile() && isReleaseArtifact(platform, entry.name, updateChannel),
    );
    const installableArtifactEntries = artifactEntries.filter((entry) =>
      isInstallableReleaseArtifact(platform, entry.name),
    );
    const updateMetadataEntries = artifactEntries.filter((entry) =>
      isUpdateMetadataArtifact(platform, entry.name, updateChannel),
    );

    if (installableArtifactEntries.length === 0) {
      return yield* Effect.fail(
        new ElectronOperationError({
          operation: "electron.package.collect-release-artifacts",
          message: `No Electron installable release artifacts were produced for ${platform}.`,
          path: releaseDirectory,
          platform,
        }),
      );
    }

    if (updateMetadataEntries.length === 0) {
      return yield* Effect.fail(
        new ElectronOperationError({
          operation: "electron.package.collect-release-artifacts",
          message: `Electron update metadata is missing for ${platform}; expected ${getRequiredUpdateMetadataLabel(
            platform,
            updateChannel,
          )}.`,
          path: releaseDirectory,
          platform,
        }),
      );
    }

    const copiedArtifacts = yield* Effect.all(
      artifactEntries.map((entry) => {
        const sourcePath = join(releaseDirectory, entry.name);
        const targetPath = join(outputDirectory, entry.name);
        return Effect.tryPromise({
          try: async () => {
            await copyFile(sourcePath, targetPath);
            return targetPath;
          },
          catch: (cause) =>
            new ElectronOperationError({
              operation: "electron.package.copy-release-artifact",
              message: errorMessage(cause),
              path: sourcePath,
              cause,
              details: { targetPath },
            }),
        });
      }),
      { concurrency: "unbounded" },
    );

    const copiedCompanionArtifacts = artifactEntries.filter((entry) =>
      isCompanionReleaseArtifact(entry.name),
    );
    if (copiedCompanionArtifacts.length === 0) {
      console.warn(`No Electron updater companion blockmaps were produced for ${platform}.`);
    }

    return copiedArtifacts;
  });

const runPackageCommandEffect = (
  input: Parameters<typeof runCommand>[0],
): Effect.Effect<void, ElectronOperationError<ElectronPackageCommandErrorDetails>> =>
  Effect.tryPromise({
    try: () => runCommand(input),
    catch: (cause) =>
      new ElectronOperationError({
        operation: "electron.package.run-command",
        message: errorMessage(cause),
        cause,
        // The environment can hold signing secrets, so the error does not include it.
        details: { command: input.command, cwd: input.cwd, label: input.label },
      }),
  });

const buildElectronPackageEffect = ({
  arch,
  electronPackageDirectory,
  outputDirectory,
  platform,
  releaseVersion,
  signed,
  stageReleaseArtifacts,
}: ElectronPackageBuildOptions): Effect.Effect<
  string[],
  ElectronOperationErrorAggregate | ElectronValidationErrorAggregate
> =>
  Effect.gen(function* () {
    yield* assertMatchingElectronReleaseHost({ arch, platform });
    const releaseDirectory = join(electronPackageDirectory, "release");
    const releaseMetadata = resolveElectronReleaseVersionMetadata(releaseVersion);

    yield* Effect.tryPromise({
      try: () => rm(releaseDirectory, { force: true, recursive: true }),
      catch: electronOperationFailure("electron.package.clean-release-directory", releaseDirectory),
    });

    yield* runPackageCommandEffect({
      command: ["bun", "run", "build"],
      cwd: electronPackageDirectory,
      env: resolveElectronBuildEnv(releaseVersion, process.env),
      label: "Electron app build",
    });
    yield* runPackageCommandEffect({
      command: [
        "bun",
        "run",
        "builder",
        "--",
        ...resolveElectronBuilderArgs({
          arch,
          platform,
          releaseVersion: releaseMetadata.releaseVersion ?? undefined,
          signed,
          stageReleaseArtifacts,
        }),
      ],
      cwd: electronPackageDirectory,
      env: resolveElectronBuilderEnv(signed, process.env),
      label: "Electron Builder package",
    });

    const verifiedFffFileSearch = yield* verifyPackagedFffFileSearchEffect({
      arch,
      platform,
      releaseDirectory,
    });
    console.log(
      `Verified packaged Claude file search payload: ${verifiedFffFileSearch.modulePath}`,
    );

    if (!stageReleaseArtifacts) {
      return [];
    }

    return yield* collectReleaseArtifactsEffect({
      outputDirectory,
      platform,
      releaseDirectory,
      updateChannel: releaseMetadata.updateChannel,
    });
  });

export const buildElectronPackage = (input: ElectronPackageBuildOptions): Promise<string[]> =>
  runElectronEffect(buildElectronPackageEffect(input));

const readFlagValue = (args: string[], name: string): string | undefined => {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  return args[index + 1];
};

const hasFlag = (args: string[], name: string): boolean => args.includes(name);

const parsePlatform = (value: string | undefined): ElectronReleasePlatform => {
  const platform = value ?? detectHostReleasePlatform(process.platform);
  if (platform === "linux" || platform === "macos" || platform === "windows") {
    return platform;
  }

  throw new ElectronValidationError({
    operation: "electron.package.parse-platform",
    message: "Expected --platform to be one of: linux, macos, windows.",
    field: "platform",
    platform: value,
  });
};

const parseArch = (value: string | undefined): ElectronReleaseArch => {
  const arch = value ?? detectHostReleaseArch(process.arch);
  if (arch === "arm64" || arch === "x64") {
    return arch;
  }

  throw new ElectronValidationError({
    operation: "electron.package.parse-arch",
    message: "Expected --arch to be one of: arm64, x64.",
    field: "arch",
    arch: value,
  });
};

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const electronPackageDirectory = dirname(scriptDirectory);

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const stageReleaseArtifacts = hasFlag(args, "--stage-release-artifacts");
    const releaseVersion = readFlagValue(args, "--release-version");
    const outputDirectory = resolve(
      electronPackageDirectory,
      readFlagValue(args, "--output-dir") ?? "release-publish",
    );

    const artifacts = await buildElectronPackage({
      arch: parseArch(readFlagValue(args, "--arch")),
      electronPackageDirectory,
      outputDirectory,
      platform: parsePlatform(readFlagValue(args, "--platform")),
      releaseVersion,
      signed: hasFlag(args, "--signed"),
      stageReleaseArtifacts,
    });

    if (stageReleaseArtifacts) {
      console.log("Staged Electron release artifacts:");
      for (const artifact of artifacts) {
        console.log(`- ${artifact}`);
      }
    }
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}
