import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { copyMcpRelay } from "@openducktor/mcp-relay/build";
import { resolveHostReleaseArch, resolveHostReleasePlatform } from "./electron-release-targets";
import { electronSidecarExecutableName } from "./electron-sidecar-manifest";
import {
  prepareElectronSidecars,
  resolveElectronSidecarBuildPlan,
} from "./prepare-electron-sidecars";

const hostPlatform = resolveHostReleasePlatform(process.platform);
const hostArch = resolveHostReleaseArch(process.arch);

const createElectronPackage = async () => {
  const electronPackageDirectory = await mkdtemp(join(tmpdir(), "openducktor-electron-sidecars-"));
  const staleOutput = join(electronPackageDirectory, "build", "sidecars", "stale");
  await mkdir(dirname(staleOutput), { recursive: true });
  await writeFile(staleOutput, "stale");
  return { electronPackageDirectory, staleOutput };
};

describe("prepareElectronSidecars", () => {
  test("uses platform-specific MCP executable names", () => {
    expect(electronSidecarExecutableName("openducktor-mcp", "macos")).toBe("openducktor-mcp");
    expect(electronSidecarExecutableName("openducktor-mcp", "windows")).toBe("openducktor-mcp.exe");
  });

  test.each([
    ["linux", "arm64", "openducktor-mcp.linux-arm64", "openducktor-mcp"],
    ["linux", "x64", "openducktor-mcp.linux-x64", "openducktor-mcp"],
    ["macos", "arm64", "openducktor-mcp.darwin-arm64", "openducktor-mcp"],
    ["macos", "x64", "openducktor-mcp.darwin-x64", "openducktor-mcp"],
    ["windows", "arm64", "openducktor-mcp.win32-arm64.exe", "openducktor-mcp.exe"],
    ["windows", "x64", "openducktor-mcp.win32-x64.exe", "openducktor-mcp.exe"],
  ] as const)("stages the MCP relay of %s %s", (platform, arch, relayFileName, sidecar) => {
    const outputDirectory = join("/electron", "build", "sidecars");
    expect(
      resolveElectronSidecarBuildPlan({ arch, electronPackageDirectory: "/electron", platform }),
    ).toEqual({
      outputDirectory,
      outputPaths: { "openducktor-mcp": join(outputDirectory, sidecar) },
      relayFileName,
    });
  });

  // `verify-electron-sidecar-package.test.ts` stages the real relay.
  test("cleans the output and stages an executable relay", async () => {
    const { electronPackageDirectory, staleOutput } = await createElectronPackage();
    const relay = join(electronPackageDirectory, "relay");
    await writeFile(relay, "a relay");

    const prepared = await prepareElectronSidecars({
      arch: hostArch,
      electronPackageDirectory,
      platform: hostPlatform,
      stageRelay: ({ outputPaths }) => copyMcpRelay(relay, outputPaths["openducktor-mcp"]),
    });

    await expect(stat(staleOutput)).rejects.toThrow();
    const outputPath = prepared.plan.outputPaths["openducktor-mcp"];
    expect(prepared.sidecars).toEqual([{ id: "openducktor-mcp", outputPath }]);
    expect(await readFile(outputPath, "utf8")).toBe("a relay");
  });

  test("reports a relay that is missing", async () => {
    const { electronPackageDirectory } = await createElectronPackage();

    await expect(
      prepareElectronSidecars({
        arch: hostArch,
        electronPackageDirectory,
        platform: hostPlatform,
        stageRelay: () => {},
      }),
    ).rejects.toMatchObject({ operation: "electron.sidecar.verify-staged" });
  });

  test("rejects a different host platform before cleaning sidecar output", async () => {
    const { electronPackageDirectory, staleOutput } = await createElectronPackage();
    let staged = false;

    await expect(
      prepareElectronSidecars({
        arch: hostArch,
        electronPackageDirectory,
        platform: hostPlatform === "macos" ? "windows" : "macos",
        stageRelay: () => {
          staged = true;
        },
      }),
    ).rejects.toMatchObject({ operation: "electron.release-target.assert-matching-host" });
    expect(staged).toBe(false);
    await expect(stat(staleOutput)).resolves.toMatchObject({ size: 5 });
  });
});
