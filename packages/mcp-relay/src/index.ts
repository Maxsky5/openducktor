import path from "node:path";

/** The platforms that have a relay. `.github/workflows/build-process-native.yml` builds each one. */
const MCP_RELAY_PLATFORMS: ReadonlySet<string> = new Set([
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
  "win32-arm64",
  "win32-x64",
]);

export const hasMcpRelay = (
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): boolean => MCP_RELAY_PLATFORMS.has(`${platform}-${arch}`);

/** The name of a released relay. `platform` and `arch` are the ones of the Node that starts it. */
export const mcpRelayFileName = (
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string => `openducktor-mcp.${platform}-${arch}${platform === "win32" ? ".exe" : ""}`;

/**
 * The relay that a source build makes for this machine. Its name has no architecture, because the
 * Bun of the build and the Node or Electron that starts the relay can have different ones.
 */
export const localMcpRelayPath = (
  workspaceRoot: string,
  platform: NodeJS.Platform = process.platform,
): string =>
  path.join(
    workspaceRoot,
    "packages",
    "mcp-relay",
    "native",
    platform === "win32" ? "openducktor-mcp.exe" : "openducktor-mcp",
  );
