import { execFile } from "node:child_process";
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { markExecutable } from "@openducktor/build-tools";
import { processNativeFileName } from "@openducktor/process-native";
import {
  copyProcessNativeModules,
  listBuiltProcessNativeFiles,
  prepareHostProcessNative,
} from "@openducktor/process-native/build";
import { sqliteMigrationCopyPlans } from "@openducktor/host/sqlite-migration-assets";
import { packageRoot, runBuildCommand } from "./build-command";

const outputPath = join(packageRoot, "dist", "cli.js");
const execFileAsync = promisify(execFile);

const CLI_BUILD_COMMAND = [
  "bun",
  "build",
  "--target=node",
  "--minify",
  "--keep-names",
  "--splitting",
  "--external",
  "vite",
  "--external",
  "@ff-labs/fff-node",
  "--external",
  "@azure/msal-node-extensions",
  "--external",
  "node-pty",
  "--external",
  "playwright-core",
  "--outdir",
  dirname(outputPath),
  "--entry-naming",
  "[name].[ext]",
  "src/cli.ts",
  "src/generated-image-worker.ts",
  "src/claude-transcript-worker.ts",
  "src/claude-sdk-helper-worker.ts",
  "src/usage-index-worker.ts",
  "src/usage-parser-worker.ts",
  "src/host-database-import-worker.ts",
] as const;

await runBuildCommand("Web CLI build", CLI_BUILD_COMMAND);
await markExecutable(outputPath);
for (const { sourceDirectory, targetDirectory } of sqliteMigrationCopyPlans(dirname(outputPath)))
  await cp(sourceDirectory, targetDirectory, { force: true, recursive: true });

// A release job puts the module of every platform in the source directory first.
prepareHostProcessNative();
copyProcessNativeModules({
  fileNames: [...new Set([processNativeFileName(), ...listBuiltProcessNativeFiles()])],
  targetDirectory: join(packageRoot, "dist", "native"),
});

const temporaryDirectory = await mkdtemp(join(tmpdir(), "openducktor-web-cli-"));
try {
  const binaryPath = join(temporaryDirectory, "openducktor-web");
  const entrypoint = process.platform === "win32" ? outputPath : binaryPath;
  if (process.platform !== "win32") await symlink(outputPath, binaryPath);
  const { stdout } = await execFileAsync("node", [entrypoint, "--help"]);
  if (!stdout.startsWith("Usage: openducktor-web")) {
    throw new Error("The built web CLI did not print help under Node.");
  }
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
