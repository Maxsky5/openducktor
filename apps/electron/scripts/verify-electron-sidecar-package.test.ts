import { afterEach, describe, expect, test } from "bun:test";
import { chmod, link, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runElectronEffect } from "../src/effect/electron-boundary";
import { resolveHostReleaseArch, resolveHostReleasePlatform } from "./electron-release-targets";
import { prepareElectronSidecars } from "./prepare-electron-sidecars";
import type { ElectronSidecarId } from "./electron-sidecar-manifest";
import {
  resolvePackagedElectronSidecarPath,
  type VerifiedPackagedElectronSidecar,
  verifyPackagedMcpInitializationEffect,
  verifyPackagedElectronSidecars,
} from "./verify-electron-sidecar-package";

const testIfUnixModeIsAvailable = process.platform === "win32" ? test.skip : test;
const releaseDirectories = new Set<string>();

const caughtError = (cause: unknown): Error =>
  cause instanceof Error ? cause : new Error(String(cause), { cause });

const makeReleaseDirectory = async (): Promise<string> => {
  const releaseDirectory = await mkdtemp(join(tmpdir(), "openducktor-electron-package-sidecars-"));
  releaseDirectories.add(releaseDirectory);
  return releaseDirectory;
};

const REQUIRED_SIDECAR_IDS = ["openducktor-mcp"] as const;

const WINDOWS_DELETE_ATTEMPTS = 20;

const isBusy = (cause: unknown): boolean =>
  cause instanceof Error && "code" in cause && cause.code === "EBUSY";

// Windows keeps an executable locked for a short time after its process exits, so the delete of
// the MCP sidecar that a test ran fails with EBUSY. Node's `maxRetries` of `rm` covers this, but
// Bun ignores it, so the delete tries again here.
const removeDirectory = async (directory: string): Promise<void> => {
  for (let attempt = 1; attempt < WINDOWS_DELETE_ATTEMPTS; attempt += 1) {
    try {
      return await rm(directory, { force: true, recursive: true });
    } catch (cause) {
      if (process.platform !== "win32" || !isBusy(cause)) throw cause;
      await Bun.sleep(100);
    }
  }
  await rm(directory, { force: true, recursive: true });
};

const removeReleaseDirectories = async (): Promise<void> => {
  await Promise.all(Array.from(releaseDirectories, removeDirectory));
  releaseDirectories.clear();
};

afterEach(removeReleaseDirectories);

const writePackagedSidecar = async ({
  arch = "x64",
  contents = "binary",
  executable = true,
  platform,
  releaseDirectory,
  sidecarId,
}: {
  arch?: "arm64" | "x64";
  contents?: string;
  executable?: boolean;
  platform: "linux" | "macos" | "windows";
  releaseDirectory: string;
  sidecarId: ElectronSidecarId;
}): Promise<string> => {
  const path = resolvePackagedElectronSidecarPath({
    arch,
    platform,
    releaseDirectory,
    sidecarId,
  });
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
  if (platform !== "windows") {
    await chmod(path, executable ? 0o755 : 0o644);
  }
  return path;
};

const writeRequiredPackagedSidecars = async ({
  arch = "x64",
  executable = true,
  platform,
  releaseDirectory,
}: {
  arch?: "arm64" | "x64";
  executable?: boolean;
  platform: "linux" | "macos" | "windows";
  releaseDirectory: string;
}): Promise<VerifiedPackagedElectronSidecar[]> =>
  Promise.all(
    REQUIRED_SIDECAR_IDS.map(async (sidecarId) => ({
      id: sidecarId,
      path: await writePackagedSidecar({
        arch,
        executable,
        platform,
        releaseDirectory,
        sidecarId,
      }),
    })),
  );

describe("verifyPackagedElectronSidecars", () => {
  // This test compiles and starts the real MCP executable on the matching host.
  test("initializes the compiled MCP sidecar from the package path", async () => {
    const releaseDirectory = await makeReleaseDirectory();
    const electronPackageDirectory = await makeReleaseDirectory();
    const platform = resolveHostReleasePlatform(process.platform);
    const arch = resolveHostReleaseArch(process.arch);
    const prepared = await prepareElectronSidecars({
      arch,
      electronPackageDirectory,
      platform,
      workspaceRoot: resolve(import.meta.dir, "../../.."),
    });
    const path = resolvePackagedElectronSidecarPath({
      arch,
      platform,
      releaseDirectory,
      sidecarId: "openducktor-mcp",
    });
    await mkdir(dirname(path), { recursive: true });
    // A link puts the 100 MB executable at the package path without a second copy on disk.
    await link(prepared.sidecars[0]!.outputPath, path);
    if (platform !== "windows") await chmod(path, 0o755);

    await expect(
      verifyPackagedElectronSidecars({ arch, platform, releaseDirectory }),
    ).resolves.toEqual([{ id: "openducktor-mcp", path }]);
    await expect(
      runElectronEffect(
        verifyPackagedMcpInitializationEffect({ path, platform, sidecarId: "openducktor-mcp" }),
      ),
    ).resolves.toBeUndefined();

    // On Linux, the disk writes the executable and its deletion for seconds after this test, and
    // the next tests stall on their own file writes. Wait for the disk inside this time limit.
    await removeReleaseDirectories();
    if (process.platform !== "win32") expect(Bun.spawnSync(["sync"]).exitCode).toBe(0);
  }, 30_000);

  test("rejects a packaged MCP sidecar that cannot initialize", async () => {
    const releaseDirectory = await makeReleaseDirectory();
    const platform = resolveHostReleasePlatform(process.platform);
    const arch = resolveHostReleaseArch(process.arch);
    const path = await writePackagedSidecar({
      arch,
      contents: "not an MCP executable",
      platform,
      releaseDirectory,
      sidecarId: "openducktor-mcp",
    });

    const error = await runElectronEffect(
      verifyPackagedMcpInitializationEffect({ path, platform, sidecarId: "openducktor-mcp" }),
    ).catch(caughtError);

    expect(error).toMatchObject({
      operation: "electron.sidecar.verify-packaged-initialization",
      path,
    });
  }, 15_000);
  test("resolves Electron Builder unpacked MCP sidecar paths", async () => {
    const releaseDirectory = await makeReleaseDirectory();

    expect(
      resolvePackagedElectronSidecarPath({
        arch: "x64",
        platform: "windows",
        releaseDirectory,
        sidecarId: "openducktor-mcp",
      }),
    ).toBe(join(releaseDirectory, "win-unpacked", "resources", "bin", "openducktor-mcp.exe"));
    expect(
      resolvePackagedElectronSidecarPath({
        arch: "arm64",
        platform: "linux",
        releaseDirectory,
        sidecarId: "openducktor-mcp",
      }),
    ).toBe(join(releaseDirectory, "linux-arm64-unpacked", "resources", "bin", "openducktor-mcp"));
    expect(
      resolvePackagedElectronSidecarPath({
        arch: "arm64",
        platform: "macos",
        releaseDirectory,
        sidecarId: "openducktor-mcp",
      }),
    ).toBe(
      join(
        releaseDirectory,
        "mac-arm64",
        "OpenDucktor.app",
        "Contents",
        "Resources",
        "bin",
        "openducktor-mcp",
      ),
    );
    expect(
      resolvePackagedElectronSidecarPath({
        arch: "x64",
        platform: "macos",
        releaseDirectory,
        sidecarId: "openducktor-mcp",
      }),
    ).toBe(
      join(
        releaseDirectory,
        "mac",
        "OpenDucktor.app",
        "Contents",
        "Resources",
        "bin",
        "openducktor-mcp",
      ),
    );
  });

  test("accepts non-empty Windows MCP sidecar without Unix executable-bit validation", async () => {
    const releaseDirectory = await makeReleaseDirectory();
    const sidecarPaths = await writeRequiredPackagedSidecars({
      platform: "windows",
      releaseDirectory,
    });

    await expect(
      verifyPackagedElectronSidecars({ arch: "x64", platform: "windows", releaseDirectory }),
    ).resolves.toEqual(sidecarPaths);
  });

  test("accepts architecture-specific Windows and Linux MCP package paths", async () => {
    const releaseDirectory = await makeReleaseDirectory();
    const windowsSidecarPaths = await writeRequiredPackagedSidecars({
      arch: "arm64",
      platform: "windows",
      releaseDirectory,
    });
    const linuxSidecarPaths = await writeRequiredPackagedSidecars({
      arch: "arm64",
      platform: "linux",
      releaseDirectory,
    });

    await expect(
      verifyPackagedElectronSidecars({ arch: "arm64", platform: "windows", releaseDirectory }),
    ).resolves.toEqual(windowsSidecarPaths);
    await expect(
      verifyPackagedElectronSidecars({ arch: "arm64", platform: "linux", releaseDirectory }),
    ).resolves.toEqual(linuxSidecarPaths);
  });

  test("rejects a missing required Windows MCP sidecar at the expected package path", async () => {
    const releaseDirectory = await makeReleaseDirectory();

    const error = await verifyPackagedElectronSidecars({
      arch: "x64",
      platform: "windows",
      releaseDirectory,
    }).catch(caughtError);

    expect(error).toMatchObject({
      _tag: "ElectronOperationError",
      operation: "electron.sidecar.verify-packaged",
    });
    if (!(error instanceof Error)) {
      throw new TypeError("Expected an Error instance.");
    }
    expect(error.message).toContain("openducktor-mcp.exe");
  });

  test("rejects an empty required Windows MCP sidecar", async () => {
    const releaseDirectory = await makeReleaseDirectory();
    await writePackagedSidecar({
      contents: "",
      platform: "windows",
      releaseDirectory,
      sidecarId: "openducktor-mcp",
    });

    await expect(
      verifyPackagedElectronSidecars({ arch: "x64", platform: "windows", releaseDirectory }),
    ).rejects.toThrow("expected a non-empty file");
  });

  test("accepts non-empty executable Linux MCP sidecar", async () => {
    const releaseDirectory = await makeReleaseDirectory();
    const sidecarPaths = await writeRequiredPackagedSidecars({
      platform: "linux",
      releaseDirectory,
    });

    await expect(
      verifyPackagedElectronSidecars({ arch: "x64", platform: "linux", releaseDirectory }),
    ).resolves.toEqual(sidecarPaths);
  });

  testIfUnixModeIsAvailable("rejects a non-executable required Linux MCP sidecar", async () => {
    const releaseDirectory = await makeReleaseDirectory();
    await writeRequiredPackagedSidecars({
      executable: false,
      platform: "linux",
      releaseDirectory,
    });

    const error = await verifyPackagedElectronSidecars({
      arch: "x64",
      platform: "linux",
      releaseDirectory,
    }).catch(caughtError);

    expect(error).toMatchObject({
      _tag: "ElectronOperationError",
      operation: "electron.sidecar.verify-packaged-executable",
    });
    if (!(error instanceof Error)) {
      throw new TypeError("Expected an Error instance.");
    }
    expect(error.message).toContain("expected an executable file");
  });

  test("accepts non-empty executable macOS MCP sidecar", async () => {
    const releaseDirectory = await makeReleaseDirectory();
    const sidecarPaths = await writeRequiredPackagedSidecars({
      arch: "arm64",
      platform: "macos",
      releaseDirectory,
    });

    await expect(
      verifyPackagedElectronSidecars({ arch: "arm64", platform: "macos", releaseDirectory }),
    ).resolves.toEqual(sidecarPaths);
  });
});
