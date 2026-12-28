import { cp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runCommand } from "@openducktor/build-tools";
import {
  type SqliteMigrationCopyPlan,
  sqliteMigrationCopyPlans,
} from "@openducktor/host/sqlite-migration-assets";
import { Effect } from "effect";
import { processNativeFileName } from "@openducktor/process-native";
import {
  copyProcessNativeModules,
  prepareHostProcessNative,
} from "@openducktor/process-native/build";
import { runElectronEffect } from "../src/effect/electron-boundary";
import {
  ElectronOperationError,
  electronOperationFailure,
  errorMessage,
} from "../src/effect/electron-errors";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(scriptDirectory, "..");

type CopySqliteMigrationsErrorDetails = { readonly targetDirectory: string };

const copySqliteMigrationsEffect = ({
  sourceDirectory,
  targetDirectory,
}: SqliteMigrationCopyPlan): Effect.Effect<
  void,
  ElectronOperationError<CopySqliteMigrationsErrorDetails>
> =>
  Effect.tryPromise({
    try: () => cp(sourceDirectory, targetDirectory, { force: true, recursive: true }),
    catch: (cause) =>
      new ElectronOperationError({
        operation: "electron.build.copy-sqlite-migrations",
        message: errorMessage(cause),
        path: sourceDirectory,
        cause,
        details: { targetDirectory },
      }),
  });

export const copyElectronSqliteMigrationsEffect = () =>
  Effect.forEach(sqliteMigrationCopyPlans(join(packageRoot, "dist")), copySqliteMigrationsEffect, {
    discard: true,
  });

/**
 * Builds the native process module of this host, unless a release job supplies it, and copies it
 * into `dist/native`, which Electron Builder unpacks.
 */
export const copyProcessNativeModuleEffect = (): Effect.Effect<void, ElectronOperationError> =>
  Effect.try({
    try: () => {
      prepareHostProcessNative();
      copyProcessNativeModules({
        fileNames: [processNativeFileName()],
        targetDirectory: join(packageRoot, "dist", "native"),
      });
    },
    catch: electronOperationFailure("electron.build.copy-process-native"),
  });

const buildElectronPackage = async (): Promise<void> => {
  await rm(join(packageRoot, "dist"), { force: true, recursive: true });
  await Promise.all([
    runCommand({
      command: ["bun", "run", "build:main"],
      cwd: packageRoot,
      label: "Electron main build",
    }),
    runCommand({
      command: ["bun", "run", "build:preload"],
      cwd: packageRoot,
      label: "Electron preload build",
    }),
    runCommand({
      command: ["bun", "run", "build:renderer"],
      cwd: packageRoot,
      label: "Electron renderer build",
    }),
  ]);
  await runElectronEffect(copyElectronSqliteMigrationsEffect());
  await runElectronEffect(copyProcessNativeModuleEffect());
};

if (import.meta.main) {
  try {
    await buildElectronPackage();
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}
