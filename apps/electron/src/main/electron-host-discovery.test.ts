import { describe, expect, test } from "bun:test";
import { resolveElectronMcpBridgeDiscoveryMode } from "./electron-host";

describe("Electron host MCP discovery composition", () => {
  test("derives production discovery ownership from packaged launch context", () => {
    expect(resolveElectronMcpBridgeDiscoveryMode(true)).toBe("production");
  });

  test("derives development discovery ownership from source launch context", () => {
    expect(resolveElectronMcpBridgeDiscoveryMode(false)).toBe("development");
  });
});
