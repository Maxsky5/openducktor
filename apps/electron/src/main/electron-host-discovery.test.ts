import { describe, expect, test } from "bun:test";
import path from "node:path";
import {
  MCP_BRIDGE_PRODUCTION_DISCOVERY_PATH_SEGMENTS,
  mcpBridgeDevelopmentDiscoveryPathSegments,
} from "@openducktor/contracts";
import { validateDevelopmentInstanceId } from "@openducktor/host";
import { resolveElectronMcpBridgeDiscoveryMode } from "./electron-host";

describe("Electron host MCP discovery composition", () => {
  test("derives production discovery ownership from packaged launch context", () => {
    expect(resolveElectronMcpBridgeDiscoveryMode(true)).toBe("production");
  });

  test("derives development discovery ownership from source launch context", () => {
    expect(resolveElectronMcpBridgeDiscoveryMode(false)).toBe("development");
  });

  test("keeps development and production discovery descriptors separate", () => {
    const runtimeDirectory = path.join("/tmp", "openducktor-electron-discovery", "runtime");
    const productionDescriptorPath = path.join(
      runtimeDirectory,
      ...MCP_BRIDGE_PRODUCTION_DISCOVERY_PATH_SEGMENTS,
    );
    const developmentDescriptorPath = path.join(
      runtimeDirectory,
      ...mcpBridgeDevelopmentDiscoveryPathSegments(
        validateDevelopmentInstanceId("electron-0123456789ab"),
      ),
    );

    expect(productionDescriptorPath).not.toBe(developmentDescriptorPath);
  });
});
