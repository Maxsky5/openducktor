/// <reference types="node" />

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const rootPackageManifestSchema = z.object({
  workspaces: z.array(z.string()),
});

function readRootWorkspacePatterns(workspaceRoot: string): string[] {
  const rootPackageJsonPath = resolve(workspaceRoot, "package.json");
  const parsed = rootPackageManifestSchema.safeParse(
    JSON.parse(readFileSync(rootPackageJsonPath, "utf8")),
  );
  if (!parsed.success) throw new Error("Root package.json must define workspaces as strings.");
  return parsed.data.workspaces;
}

/** The package.json of each workspace of the root package.json. */
export function workspacePackageJsonPaths(workspaceRoot = process.cwd()): string[] {
  return readRootWorkspacePatterns(workspaceRoot).flatMap((pattern) =>
    [...new Bun.Glob(`${pattern}/package.json`).scanSync(workspaceRoot)].sort(),
  );
}
