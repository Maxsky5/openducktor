import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildMcpRelay,
  copyMcpRelay,
  prepareMcpRelay,
  webMcpRelayFileNames,
} from "../scripts/build-relay";
import { checkMcpRelay } from "../scripts/check-relay";
import { hasMcpRelay, mcpRelayFileName } from "./index";

// Cargo builds the relay first. Cargo skips the work when the build is current.
if (hasMcpRelay()) buildMcpRelay();
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const createDirectory = () => {
  const directory = mkdtempSync(path.join(tmpdir(), "odt-mcp-relay-"));
  directories.push(directory);
  return directory;
};
const buildScript = path.join(import.meta.dirname, "..", "scripts", "build-relay.ts");
const runBuild = (env: NodeJS.ProcessEnv) => {
  const result = Bun.spawnSync([process.execPath, "run", buildScript], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { exitCode: result.exitCode, stdout: `${result.stdout}`, stderr: `${result.stderr}` };
};

describe("MCP relay build", () => {
  test("names the relay of each listed platform", () => {
    expect(mcpRelayFileName("linux", "arm64")).toBe("openducktor-mcp.linux-arm64");
    expect(mcpRelayFileName("win32", "x64")).toBe("openducktor-mcp.win32-x64.exe");
    expect(hasMcpRelay("darwin", "x64")).toBe(true);
    expect(hasMcpRelay("linux", "riscv64")).toBe(false);
    expect(hasMcpRelay("freebsd", "x64")).toBe(false);
  });

  test("names the relay of a web build for the Node that runs it", () => {
    for (const arch of ["arm64", "x64"])
      expect(webMcpRelayFileNames({ platform: "darwin", arch }, {})).toEqual([
        `openducktor-mcp.darwin-${arch}`,
      ]);
    expect(webMcpRelayFileNames({ platform: "freebsd", arch: "x64" }, {})).toEqual([]);
  });

  test.if(hasMcpRelay())("copies a relay over an older file, and the copy runs", async () => {
    const relay = path.join(createDirectory(), mcpRelayFileName());
    writeFileSync(relay, "an older relay");
    chmodSync(relay, 0o444);
    copyMcpRelay(prepareMcpRelay(mcpRelayFileName(), {}), relay);
    await checkMcpRelay(relay);
  });

  test.if(hasMcpRelay())(
    "takes the executable from the target directory of the user",
    async () => {
      const { exitCode, stdout, stderr } = runBuild({ CARGO_TARGET_DIR: createDirectory() });
      expect({ exitCode, stderr }).toMatchObject({ exitCode: 0 });
      await checkMcpRelay(stdout.trim().replace("Built ", ""));
    },
    60_000,
  );

  test.if(hasMcpRelay())("tells how to install a missing Cargo", () => {
    const { exitCode, stderr } = runBuild({ PATH: createDirectory(), Path: undefined });
    expect(exitCode).toBe(1);
    expect(stderr).toContain("Install Rust from https://rustup.rs");
  });

  test("names a downloaded relay that is missing", () => {
    const env = { OPENDUCKTOR_MCP_RELAY: "prebuilt" };
    expect(() => prepareMcpRelay("openducktor-mcp.plan9-x64", env)).toThrow(
      "The MCP relay openducktor-mcp.plan9-x64 is missing",
    );
    expect(() => prepareMcpRelay("x", { OPENDUCKTOR_MCP_RELAY: "yes" })).toThrow("Received yes.");
  });
});
