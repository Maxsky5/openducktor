import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Returns the config directory that the test preload made. MCP discovery in tests reads only this
 * folder, so a test without a host URL never finds the discovery file of a running host.
 */
export const readTestConfigDir = (): string => {
  const configDir = process.env.OPENDUCKTOR_CONFIG_DIR;
  const relative = configDir === undefined ? ".." : path.relative(tmpdir(), configDir);
  if (configDir === undefined || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(
      `MCP tests need the config directory of the test preload under ${tmpdir()}, but OPENDUCKTOR_CONFIG_DIR is ${configDir ?? "not set"}. Run bun test from packages/openducktor-mcp.`,
    );
  }
  return configDir;
};
