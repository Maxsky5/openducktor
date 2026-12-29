import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runCommand } from "@openducktor/build-tools";

export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const runBuildCommand = (label: string, command: readonly [string, ...string[]]) =>
  runCommand({ command, cwd: packageRoot, label });
