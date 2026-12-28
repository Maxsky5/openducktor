import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

const packageManifestSchema = z.object({
  name: z.string(),
  version: z.string(),
});

// The native process modules of `.github/workflows/build-process-native.yml`.
const expectedPackageFiles = [
  "dist/cli.js",
  "dist/web-shell/index.html",
  "dist/native/process-native.darwin-arm64.node",
  "dist/native/process-native.darwin-x64.node",
  "dist/native/process-native.linux-arm64.node",
  "dist/native/process-native.linux-x64.node",
  "dist/native/process-native.win32-arm64.node",
  "dist/native/process-native.win32-x64.node",
] as const;

const version = process.argv[2]?.trim();

if (!version) {
  throw new Error("Usage: bun run scripts/prepare-web-publish-packages.ts <semver-version>");
}

const repoRoot = path.resolve(import.meta.dir, "..");
const packageRoot = path.join(repoRoot, "packages/openducktor-web");
const manifestPath = path.join(packageRoot, "package.json");
const manifest = packageManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));

if (manifest.name !== "@openducktor/web") {
  throw new Error(`Expected ${manifestPath} to describe @openducktor/web.`);
}
if (manifest.version !== version) {
  throw new Error(
    `@openducktor/web version ${manifest.version} does not match release version ${version}.`,
  );
}

const assertFile = (filePath: string): void => {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    throw new Error(`Missing required @openducktor/web package file: ${filePath}`);
  }
};

for (const relativePath of expectedPackageFiles) {
  assertFile(path.join(packageRoot, relativePath));
}

console.log("@openducktor/web package contents are ready for npm publish.");
