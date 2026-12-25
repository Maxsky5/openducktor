import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { hasMcpRelay, localMcpRelayPath, mcpRelayFileName } from "../src/index";

const packageDirectory = path.join(import.meta.dirname, "..");
const workspaceRoot = path.join(packageDirectory, "..", "..");
const nativeDirectory = path.join(packageDirectory, "native");

/** The part of a Cargo message that names a file. */
type CargoMessage = { readonly executable?: string | null };

/**
 * Copies a relay into a shell build. A running relay keeps its old file, because a system can refuse
 * a write to a program that runs. A downloaded artifact has no executable bit.
 */
export const copyMcpRelay = (source: string, target: string): void => {
  if (!existsSync(target) || !readFileSync(target).equals(readFileSync(source))) {
    mkdirSync(path.dirname(target), { recursive: true });
    rmSync(target, { force: true });
    copyFileSync(source, target);
  }
  chmodSync(target, 0o755);
};

const runCargo = () => {
  try {
    return Bun.spawnSync(
      ["cargo", "build", "--release", "--locked", "--message-format=json-render-diagnostics"],
      { cwd: packageDirectory, stdout: "pipe", stderr: "inherit" },
    );
  } catch (cause) {
    throw new Error(BUILD_FAILURE, { cause });
  }
};

const BUILD_FAILURE =
  "The MCP relay did not build. Install Rust from https://rustup.rs and run `bun run --filter @openducktor/mcp-relay build` again.";

/**
 * Builds the relay of this machine. The release workflow `build-process-native.yml` builds the relay
 * of each platform with Cargo itself.
 */
export const buildMcpRelay = (): string => {
  const { exitCode, stdout } = runCargo();
  if (exitCode !== 0) throw new Error(BUILD_FAILURE);
  // Cargo names the file, because the settings of the user can move its target directory.
  const messages: CargoMessage[] = stdout
    .toString()
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const executable = messages.findLast((message) => message.executable)?.executable;
  if (!executable) throw new Error("Cargo named no executable for the MCP relay.");
  const output = localMcpRelayPath(workspaceRoot);
  copyMcpRelay(executable, output);
  return output;
};

/** A release job downloads the relay of each platform first and sets `prebuilt`. */
const usesDownloadedRelays = (env: NodeJS.ProcessEnv): boolean => {
  const mode = env.OPENDUCKTOR_MCP_RELAY;
  if (mode !== undefined && mode !== "" && mode !== "prebuilt")
    throw new Error(`Set OPENDUCKTOR_MCP_RELAY to prebuilt, or leave it unset. Received ${mode}.`);
  return mode === "prebuilt";
};

/** The file for a relay name: the downloaded relay, or the relay of this machine. */
export const prepareMcpRelay = (fileName: string, env: NodeJS.ProcessEnv = process.env): string => {
  if (!usesDownloadedRelays(env)) return buildMcpRelay();
  const downloaded = path.join(nativeDirectory, fileName);
  if (!existsSync(downloaded))
    throw new Error(
      `The MCP relay ${fileName} is missing in ${nativeDirectory}. Download the release build of this platform, or unset OPENDUCKTOR_MCP_RELAY.`,
    );
  return downloaded;
};

/** The relay names of a web build: every downloaded relay, or the one for the Node that runs it. */
export const webMcpRelayFileNames = (
  node: { platform: NodeJS.Platform; arch: string },
  env: NodeJS.ProcessEnv = process.env,
): string[] => {
  if (usesDownloadedRelays(env))
    return readdirSync(nativeDirectory).filter((name) => name.startsWith("openducktor-mcp."));
  return hasMcpRelay(node.platform, node.arch) ? [mcpRelayFileName(node.platform, node.arch)] : [];
};

if (import.meta.main) {
  if (hasMcpRelay()) console.log(`Built ${buildMcpRelay()}`);
  else console.log(`${process.platform}-${process.arch} has no MCP relay.`);
}
