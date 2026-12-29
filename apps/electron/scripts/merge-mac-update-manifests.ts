import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Effect } from "effect";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { runElectronEffect } from "../src/effect/electron-boundary";
import {
  type ElectronOperationError,
  ElectronValidationError,
  electronOperationFailure,
  errorMessage,
} from "../src/effect/electron-errors";
import {
  createMacUpdateManifestPattern,
  defaultElectronUpdateChannel,
  detectMacUpdateArtifactArchFromUrl,
  getCanonicalMacUpdateManifestName,
} from "./electron-release-artifacts";

// `readManifest` puts the file name before each message.
const MISSING_FILES = "does not contain a files list.";
const MISSING_VERSION = "does not contain a release version.";
const MISSING_URL = "contains an update file without a url.";

const macUpdateManifestSchema = z.looseObject(
  {
    files: z.array(
      z.looseObject({ url: z.string(MISSING_URL).regex(/\S/, MISSING_URL) }, MISSING_URL),
      MISSING_FILES,
    ),
    version: z.string(MISSING_VERSION).regex(/\S/, MISSING_VERSION),
  },
  "is not a YAML object.",
);

type MacUpdateManifest = z.output<typeof macUpdateManifestSchema>;

const readManifest = (
  assetsDirectory: string,
  fileName: string,
): Effect.Effect<MacUpdateManifest, ElectronOperationError | ElectronValidationError> =>
  Effect.gen(function* () {
    const manifestPath = join(assetsDirectory, fileName);
    const source = yield* Effect.tryPromise({
      try: () => readFile(manifestPath, "utf8"),
      catch: electronOperationFailure("electron.package.read-mac-update-manifest", manifestPath),
    });
    const parsedYaml = yield* Effect.try({
      try: () => parse(source),
      catch: (cause) =>
        new ElectronValidationError({
          operation: "electron.package.parse-mac-update-manifest",
          message: errorMessage(cause),
          field: "manifest",
          cause,
        }),
    });
    const manifest = macUpdateManifestSchema.safeParse(parsedYaml);
    if (!manifest.success) {
      return yield* Effect.fail(
        new ElectronValidationError({
          operation: "electron.package.parse-mac-update-manifest",
          message: `${fileName} ${manifest.error.issues[0]?.message}`,
          cause: manifest.error,
        }),
      );
    }
    return manifest.data;
  });

const mergeMacUpdateManifestsEffect = (
  assetsDirectory: string,
  updateChannel = defaultElectronUpdateChannel,
): Effect.Effect<string | null, ElectronOperationError | ElectronValidationError> =>
  Effect.gen(function* () {
    const entries = yield* Effect.tryPromise({
      try: () => readdir(assetsDirectory, { withFileTypes: true }),
      catch: electronOperationFailure("electron.package.read-mac-update-assets", assetsDirectory),
    });
    const canonicalMacUpdateManifestName = getCanonicalMacUpdateManifestName(updateChannel);
    const macUpdateManifestPattern = createMacUpdateManifestPattern(updateChannel);
    const manifestNames = entries
      .filter((entry) => entry.isFile() && macUpdateManifestPattern.test(entry.name))
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right));

    const [firstManifestName] = manifestNames;
    if (firstManifestName === undefined) {
      return null;
    }

    const canonicalName = manifestNames.includes(canonicalMacUpdateManifestName)
      ? canonicalMacUpdateManifestName
      : firstManifestName;
    const canonical = yield* readManifest(assetsDirectory, canonicalName);
    const filesByUrl = new Map<string, MacUpdateManifest["files"][number]>();

    for (const manifestName of manifestNames) {
      const manifest = yield* readManifest(assetsDirectory, manifestName);
      if (manifest.version !== canonical.version) {
        return yield* Effect.fail(
          new ElectronValidationError({
            operation: "electron.package.merge-mac-update-manifests",
            message: `Cannot merge macOS update manifests with different versions: ${canonical.version} and ${manifest.version}.`,
            field: "version",
          }),
        );
      }
      for (const file of manifest.files) {
        filesByUrl.set(file.url, file);
      }
    }

    const mergedFiles = [...filesByUrl.values()].sort((left, right) =>
      left.url.localeCompare(right.url),
    );
    const presentArchitectures = new Set(
      mergedFiles.map((file) => detectMacUpdateArtifactArchFromUrl(file.url)),
    );
    const hasArm64Artifact = entries.some(
      (entry) => entry.isFile() && entry.name.includes("mac-arm64"),
    );
    const hasX64Artifact = entries.some(
      (entry) => entry.isFile() && entry.name.includes("mac-x64"),
    );
    if (hasArm64Artifact && hasX64Artifact) {
      if (!presentArchitectures.has("arm64") || !presentArchitectures.has("x64")) {
        return yield* Effect.fail(
          new ElectronValidationError({
            operation: "electron.package.merge-mac-update-manifests",
            message: `Canonical ${canonicalMacUpdateManifestName} must include both arm64 and x64 update files.`,
            field: "files",
          }),
        );
      }
    }

    const merged: MacUpdateManifest = {
      ...canonical,
      files: mergedFiles,
    };

    const canonicalPath = join(assetsDirectory, canonicalMacUpdateManifestName);
    yield* Effect.tryPromise({
      try: () => writeFile(canonicalPath, stringify(merged), "utf8"),
      catch: electronOperationFailure("electron.package.write-mac-update-manifest", canonicalPath),
    });

    for (const manifestName of manifestNames) {
      if (manifestName !== canonicalMacUpdateManifestName) {
        const manifestPath = join(assetsDirectory, manifestName);
        yield* Effect.tryPromise({
          try: () => rm(manifestPath, { force: true }),
          catch: electronOperationFailure(
            "electron.package.remove-mac-update-manifest",
            manifestPath,
          ),
        });
      }
    }

    return canonicalPath;
  });

export const mergeMacUpdateManifests = (
  assetsDirectory: string,
  updateChannel = defaultElectronUpdateChannel,
): Promise<string | null> =>
  runElectronEffect(mergeMacUpdateManifestsEffect(assetsDirectory, updateChannel));

if (import.meta.main) {
  const assetsDirectory = process.argv[2];
  const updateChannel = process.argv[3] ?? defaultElectronUpdateChannel;
  if (!assetsDirectory) {
    console.error(
      "Usage: bun run apps/electron/scripts/merge-mac-update-manifests.ts <assets-dir> [update-channel]",
    );
    process.exit(1);
  }

  await mergeMacUpdateManifests(assetsDirectory, updateChannel)
    .then((mergedPath) => {
      if (mergedPath) {
        console.log(`Merged macOS update manifest: ${basename(mergedPath)}`);
      } else {
        console.log("No macOS update manifests found to merge.");
      }
    })
    .catch((cause: unknown) => {
      console.error(cause);
      process.exit(1);
    });
}
