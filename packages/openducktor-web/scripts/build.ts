import { rm } from "node:fs/promises";
import { join } from "node:path";
import { packageRoot, runBuildCommand } from "./build-command";

await rm(join(packageRoot, "dist"), { force: true, recursive: true });
await runBuildCommand("Web shell and CLI builds", [
  "bun",
  "run",
  "--parallel",
  "build:web-shell",
  "build:cli",
]);
await runBuildCommand("Standalone web client build", ["bun", "run", "build:client"]);
