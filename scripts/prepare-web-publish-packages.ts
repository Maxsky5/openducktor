import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

type PackageManifest = {
  name: string;
  version: string;
};

const packageManifestSchema: z.ZodType<PackageManifest> = z.object({
  name: z.string(),
  version: z.string(),
});

const readPackageManifest = (manifestPath: string): PackageManifest =>
  packageManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));

// The native process modules and MCP relays of `.github/workflows/build-process-native.yml`.
const expectedPackageFiles = [
  "dist/cli.js",
  "dist/openducktor-mcp.js",
  "dist/web-shell/index.html",
  "dist/native/process-native.darwin-arm64.node",
  "dist/native/process-native.darwin-x64.node",
  "dist/native/process-native.linux-arm64.node",
  "dist/native/process-native.linux-x64.node",
  "dist/native/process-native.win32-arm64.node",
  "dist/native/process-native.win32-x64.node",
  "dist/native/openducktor-mcp.darwin-arm64",
  "dist/native/openducktor-mcp.darwin-x64",
  "dist/native/openducktor-mcp.linux-arm64",
  "dist/native/openducktor-mcp.linux-x64",
  "dist/native/openducktor-mcp.win32-arm64.exe",
  "dist/native/openducktor-mcp.win32-x64.exe",
] as const;

const version = process.argv[2]?.trim();

if (
  !version ||
  !/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$/.test(version)
) {
  throw new Error("Usage: bun run scripts/prepare-web-publish-packages.ts <semver-version>");
}

const repoRoot = path.resolve(import.meta.dir, "..");
const packageRoot = path.join(repoRoot, "packages/openducktor-web");
const manifestPath = path.join(packageRoot, "package.json");
const manifest = readPackageManifest(manifestPath);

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
