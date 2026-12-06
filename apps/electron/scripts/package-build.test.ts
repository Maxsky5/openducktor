import { describe, expect, it, onTestFinished, spyOn } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { runCommand } from "@openducktor/build-tools";
import { resolveHostReleaseArch, resolveHostReleasePlatform } from "./electron-release-targets";
import {
  buildElectronPackage,
  collectReleaseArtifacts,
  isInstallableReleaseArtifact,
  isReleaseArtifact,
  isUpdateMetadataArtifact,
  resolveElectronBuildEnv,
  resolveElectronBuilderArgs,
  resolveElectronBuilderEnv,
  resolveElectronReleaseVersionMetadata,
} from "./package-build";

const caughtError = (cause: unknown): Error =>
  cause instanceof Error ? cause : new Error(String(cause), { cause });

const assertChildEnvironment = (
  env: NodeJS.ProcessEnv,
  expected: Record<string, string | null>,
): Promise<void> =>
  runCommand({
    command: [
      process.execPath,
      "--no-env-file",
      "-e",
      `import assert from "node:assert/strict";
    const expected = ${JSON.stringify(expected)};
    const actual = Object.fromEntries(Object.keys(expected).map(key => [key, process.env[key] ?? null]));
    assert.deepEqual(actual, expected);`,
    ],
    cwd: process.cwd(),
    env,
    label: "Package environment check",
  });

describe("build Electron release artifact", () => {
  it("rejects a host mismatch before deleting release or sidecar output", async () => {
    const electronPackageDirectory = await mkdtemp(join(tmpdir(), "openducktor-host-mismatch-"));
    const releaseFile = join(electronPackageDirectory, "release", "keep");
    const sidecarFile = join(electronPackageDirectory, "build", "sidecars", "keep");
    await mkdir(join(electronPackageDirectory, "release"), { recursive: true });
    await mkdir(join(electronPackageDirectory, "build", "sidecars"), { recursive: true });
    await writeFile(releaseFile, "release");
    await writeFile(sidecarFile, "sidecar");

    try {
      const hostArch = resolveHostReleaseArch(process.arch);
      const error = await buildElectronPackage({
        arch: hostArch === "x64" ? "arm64" : "x64",
        electronPackageDirectory,
        outputDirectory: undefined,
        platform: resolveHostReleasePlatform(process.platform),
        signed: false,
        stageReleaseArtifacts: false,
        workspaceRoot: electronPackageDirectory,
      }).catch(caughtError);

      expect(error).toMatchObject({ operation: "electron.release-target.assert-matching-host" });
      if (!(error instanceof Error)) throw new TypeError("Expected a host mismatch error.");
      expect(error.message).toContain("Build the package on a");
      await expect(stat(releaseFile)).resolves.toMatchObject({ size: 7 });
      await expect(stat(sidecarFile)).resolves.toMatchObject({ size: 7 });
    } finally {
      await rm(electronPackageDirectory, { force: true, recursive: true });
    }
  });
  it("builds signed macOS artifacts without disabling notarization", () => {
    expect(
      resolveElectronBuilderArgs({
        arch: "arm64",
        platform: "macos",
        signed: true,
        stageReleaseArtifacts: true,
      }),
    ).toEqual([
      "--config",
      "electron-builder.yml",
      "--mac",
      "--arm64",
      "--publish",
      "never",
      "-c.forceCodeSigning=true",
    ]);
  });

  it("builds local signed macOS packages without timestamps or notarization", () => {
    expect(
      resolveElectronBuilderArgs({
        arch: "arm64",
        platform: "macos",
        signed: true,
        stageReleaseArtifacts: false,
      }),
    ).toEqual([
      "--config",
      "electron-builder.yml",
      "--mac",
      "dmg",
      "--arm64",
      "--publish",
      "never",
      "-c.forceCodeSigning=true",
      "-c.mac.notarize=false",
      "-c.mac.timestamp=none",
      "-c.dmg.writeUpdateInfo=false",
    ]);
  });

  it("builds prerelease artifacts with beta update metadata and packaged app version", () => {
    expect(
      resolveElectronBuilderArgs({
        arch: "arm64",
        platform: "macos",
        releaseVersion: "0.4.0-beta.2",
        signed: true,
        stageReleaseArtifacts: true,
      }),
    ).toEqual([
      "--config",
      "electron-builder.yml",
      "--mac",
      "--arm64",
      "--publish",
      "never",
      "-c.publish.channel=beta",
      "-c.extraMetadata.version=0.4.0-beta.2",
      "-c.extraMetadata.shortVersion=0.4.0",
      "-c.extraMetadata.shortVersionWindows=0.4.0.0",
      "-c.mac.bundleShortVersion=0.4.0",
      "-c.mac.bundleVersion=0.4.0",
      "-c.forceCodeSigning=true",
    ]);
  });

  it.each([undefined, "0.4.0-beta.2"])(
    "passes release version %s into the renderer child",
    async (releaseVersion) => {
      const env = {
        ...process.env,
        OPENDUCKTOR_PACKAGE_TEST: "ordinary-build-variable",
        ODT_APP_VERSION: "parent-version",
      };
      await assertChildEnvironment(resolveElectronBuildEnv(releaseVersion, env), {
        ODT_APP_VERSION: releaseVersion ?? "parent-version",
        OPENDUCKTOR_PACKAGE_TEST: "ordinary-build-variable",
      });
      // The renderer environment is checked in a real subprocess.
    },
    5_000,
  );

  it.each([
    { name: "unsigned", signed: false },
    { name: "signed", signed: true },
  ])(
    "passes the $name builder environment into the child",
    async ({ signed }) => {
      const credentials = {
        CSC_LINK: "synthetic-certificate",
        CSC_KEY_PASSWORD: "synthetic-key-password",
        CSC_NAME: "synthetic-certificate-name",
        APPLE_ID: "synthetic-apple-id",
        APPLE_APP_SPECIFIC_PASSWORD: "synthetic-apple-password",
        APPLE_TEAM_ID: "synthetic-team-id",
      };
      const parentValues = Object.fromEntries(
        Object.keys(credentials).map((key) => [key, process.env[key]]),
      );

      try {
        Object.assign(process.env, credentials);
        const env = {
          ...process.env,
          CSC_IDENTITY_AUTO_DISCOVERY: "true",
          OPENDUCKTOR_PACKAGE_TEST: "ordinary-build-variable",
        };
        await assertChildEnvironment(resolveElectronBuilderEnv(signed, env), {
          ...Object.fromEntries(
            Object.entries(credentials).map(([key, value]) => [key, signed ? value : null]),
          ),
          CSC_IDENTITY_AUTO_DISCOVERY: signed ? "true" : "false",
          OPENDUCKTOR_PACKAGE_TEST: "ordinary-build-variable",
        });
      } finally {
        for (const [key, value] of Object.entries(parentValues)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
      // The builder environment is checked in a real subprocess.
    },
    5_000,
  );

  it("derives the updater channel from prerelease versions", () => {
    expect(resolveElectronReleaseVersionMetadata(undefined)).toEqual({
      desktopVersion: null,
      releaseVersion: null,
      updateChannel: "latest",
    });
    expect(resolveElectronReleaseVersionMetadata("0.4.0")).toEqual({
      desktopVersion: "0.4.0",
      releaseVersion: "0.4.0",
      updateChannel: "latest",
    });
    expect(resolveElectronReleaseVersionMetadata("0.4.0-beta.2")).toEqual({
      desktopVersion: "0.4.0",
      releaseVersion: "0.4.0-beta.2",
      updateChannel: "beta",
    });
  });

  it("builds unsigned Linux artifacts without macOS notarization overrides", () => {
    expect(
      resolveElectronBuilderArgs({
        arch: "x64",
        platform: "linux",
        signed: false,
        stageReleaseArtifacts: false,
      }),
    ).toEqual([
      "--config",
      "electron-builder.yml",
      "--linux",
      "AppImage",
      "--x64",
      "--publish",
      "never",
    ]);
  });

  it("builds local unsigned Windows packages without signing the executable", () => {
    expect(
      resolveElectronBuilderArgs({
        arch: "x64",
        platform: "windows",
        signed: false,
        stageReleaseArtifacts: false,
      }),
    ).toEqual([
      "--config",
      "electron-builder.yml",
      "--win",
      "nsis",
      "--x64",
      "--publish",
      "never",
      "-c.win.signExecutable=false",
    ]);
  });

  it.each(["arm64", "x64"] as const)("ad-hoc signs local macOS %s packages", (arch) => {
    expect(
      resolveElectronBuilderArgs({
        arch,
        platform: "macos",
        signed: false,
        stageReleaseArtifacts: false,
      }),
    ).toEqual([
      "--config",
      "electron-builder.yml",
      "--mac",
      "dmg",
      `--${arch}`,
      "--publish",
      "never",
      "-c.mac.notarize=false",
      "-c.mac.identity=-",
      "-c.mac.hardenedRuntime=false",
      "-c.dmg.writeUpdateInfo=false",
    ]);
  });

  it("keeps release artifact selection platform-specific", () => {
    expect(isReleaseArtifact("linux", "OpenDucktor-0.3.1-linux-x64.AppImage")).toBe(true);
    expect(isReleaseArtifact("linux", "OpenDucktor-0.3.1-linux-x64.deb")).toBe(true);
    expect(isReleaseArtifact("linux", "OpenDucktor-0.3.1-linux-x64.dmg")).toBe(false);
    expect(isReleaseArtifact("macos", "OpenDucktor-0.3.1-mac-arm64.dmg")).toBe(true);
    expect(isReleaseArtifact("macos", "OpenDucktor-0.3.1-mac-arm64.dmg.blockmap")).toBe(true);
    expect(isReleaseArtifact("macos", "OpenDucktor-0.3.1-mac-arm64.zip")).toBe(true);
    expect(isReleaseArtifact("macos", "latest-mac.yml")).toBe(true);
    expect(isReleaseArtifact("macos", "latest-mac-x64.yml")).toBe(true);
    expect(isReleaseArtifact("macos", "latest-mac-.yml")).toBe(false);
    expect(isReleaseArtifact("macos", "beta-mac.yml", "beta")).toBe(true);
    expect(isReleaseArtifact("macos", "latest-mac.yml", "beta")).toBe(false);
    expect(isReleaseArtifact("macos", "OpenDucktor.app")).toBe(false);
    expect(isReleaseArtifact("macos", "builder-debug.yml")).toBe(false);
    expect(isReleaseArtifact("windows", "latest.yml")).toBe(true);
    expect(isReleaseArtifact("linux", "latest-linux.yml")).toBe(true);
    expect(isReleaseArtifact("windows", "OpenDucktor-0.3.1-windows-x64.exe")).toBe(true);
    expect(isReleaseArtifact("windows", "OpenDucktor-0.3.1-windows-x64.AppImage")).toBe(false);

    expect(isInstallableReleaseArtifact("macos", "OpenDucktor-0.3.1-mac-arm64.dmg")).toBe(true);
    expect(isInstallableReleaseArtifact("macos", "OpenDucktor-0.3.1-mac-arm64.dmg.blockmap")).toBe(
      false,
    );
    expect(isUpdateMetadataArtifact("macos", "latest-mac.yml")).toBe(true);
    expect(isUpdateMetadataArtifact("macos", "beta-mac.yml", "beta")).toBe(true);
    expect(isUpdateMetadataArtifact("macos", "latest.yml")).toBe(false);
  });

  it("copies platform release artifacts and update metadata into the publish directory", async () => {
    const baseDirectory = await mkdtemp(join(tmpdir(), "openducktor-electron-release-"));
    const releaseDirectory = join(baseDirectory, "release");
    const outputDirectory = join(baseDirectory, "release-publish");

    try {
      await mkdir(releaseDirectory, { recursive: true });
      await Promise.all([
        writeFile(join(releaseDirectory, "OpenDucktor-0.3.1-mac-arm64.dmg"), "dmg"),
        writeFile(join(releaseDirectory, "OpenDucktor-0.3.1-mac-arm64.dmg.blockmap"), "blockmap"),
        writeFile(join(releaseDirectory, "latest-mac.yml"), "metadata"),
        writeFile(join(releaseDirectory, "OpenDucktor-0.3.1-linux-x64.AppImage"), "app"),
        writeFile(join(releaseDirectory, "latest-linux.yml"), "linux metadata"),
      ]);

      const artifacts = await collectReleaseArtifacts({
        outputDirectory,
        platform: "macos",
        releaseDirectory,
      });

      expect(artifacts.map((artifact) => basename(artifact)).sort()).toEqual([
        "OpenDucktor-0.3.1-mac-arm64.dmg",
        "OpenDucktor-0.3.1-mac-arm64.dmg.blockmap",
        "latest-mac.yml",
      ]);
      const outputEntries = await readdir(outputDirectory);
      expect(outputEntries.sort()).toEqual([
        "OpenDucktor-0.3.1-mac-arm64.dmg",
        "OpenDucktor-0.3.1-mac-arm64.dmg.blockmap",
        "latest-mac.yml",
      ]);
    } finally {
      await rm(baseDirectory, { force: true, recursive: true });
    }
  });

  it("copies channel-specific release metadata for prerelease artifacts", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const baseDirectory = await mkdtemp(join(tmpdir(), "openducktor-electron-release-"));
    const releaseDirectory = join(baseDirectory, "release");
    const outputDirectory = join(baseDirectory, "release-publish");

    try {
      await mkdir(releaseDirectory, { recursive: true });
      await Promise.all([
        writeFile(join(releaseDirectory, "OpenDucktor-0.4.0-beta.2-mac-arm64.dmg"), "dmg"),
        writeFile(join(releaseDirectory, "beta-mac.yml"), "metadata"),
        writeFile(join(releaseDirectory, "latest-mac.yml"), "stable metadata"),
      ]);

      const artifacts = await collectReleaseArtifacts({
        outputDirectory,
        platform: "macos",
        releaseDirectory,
        updateChannel: "beta",
      });

      expect(artifacts.map((artifact) => basename(artifact)).sort()).toEqual([
        "OpenDucktor-0.4.0-beta.2-mac-arm64.dmg",
        "beta-mac.yml",
      ]);
      expect((await readdir(outputDirectory)).sort()).toEqual([
        "OpenDucktor-0.4.0-beta.2-mac-arm64.dmg",
        "beta-mac.yml",
      ]);
      expect(warn.mock.calls).toEqual([
        ["No Electron updater companion blockmaps were produced for macos."],
      ]);
    } finally {
      await rm(baseDirectory, { force: true, recursive: true });
    }
  });

  it("preserves release directory read errors that are not missing-directory failures", async () => {
    const baseDirectory = await mkdtemp(join(tmpdir(), "openducktor-electron-release-"));
    const releaseDirectory = join(baseDirectory, "release");
    const outputDirectory = join(baseDirectory, "release-publish");

    try {
      await writeFile(releaseDirectory, "not a directory");

      const error = await collectReleaseArtifacts({
        outputDirectory,
        platform: "macos",
        releaseDirectory,
      }).catch(caughtError);

      expect(error).toBeInstanceOf(Error);
      if (!(error instanceof Error)) throw error;
      expect(error.message).not.toContain("Electron release directory is missing");
    } finally {
      await rm(baseDirectory, { force: true, recursive: true });
    }
  });

  it("uses a typed error when the release directory is missing", async () => {
    const baseDirectory = await mkdtemp(join(tmpdir(), "openducktor-electron-release-"));
    const releaseDirectory = join(baseDirectory, "release");
    const outputDirectory = join(baseDirectory, "release-publish");

    try {
      const error = await collectReleaseArtifacts({
        outputDirectory,
        platform: "macos",
        releaseDirectory,
      }).catch(caughtError);

      expect(error).toMatchObject({
        _tag: "ElectronOperationError",
        operation: "electron.package.read-release-directory",
        path: releaseDirectory,
      });
      if (!(error instanceof Error)) {
        throw new TypeError("Expected an Error instance.");
      }
      expect(error.message).toBe(`Electron release directory is missing: ${releaseDirectory}`);
    } finally {
      await rm(baseDirectory, { force: true, recursive: true });
    }
  });

  it("uses a typed error when no platform installable release artifacts were produced", async () => {
    const baseDirectory = await mkdtemp(join(tmpdir(), "openducktor-electron-release-"));
    const releaseDirectory = join(baseDirectory, "release");
    const outputDirectory = join(baseDirectory, "release-publish");

    try {
      await mkdir(releaseDirectory, { recursive: true });

      const error = await collectReleaseArtifacts({
        outputDirectory,
        platform: "macos",
        releaseDirectory,
      }).catch(caughtError);

      expect(error).toMatchObject({
        _tag: "ElectronOperationError",
        operation: "electron.package.collect-release-artifacts",
        path: releaseDirectory,
        platform: "macos",
      });
      if (!(error instanceof Error)) {
        throw new TypeError("Expected an Error instance.");
      }
      expect(error.message).toBe(
        "No Electron installable release artifacts were produced for macos.",
      );
    } finally {
      await rm(baseDirectory, { force: true, recursive: true });
    }
  });

  it("uses a typed error when updater metadata is missing from staged release artifacts", async () => {
    const baseDirectory = await mkdtemp(join(tmpdir(), "openducktor-electron-release-"));
    const releaseDirectory = join(baseDirectory, "release");
    const outputDirectory = join(baseDirectory, "release-publish");

    try {
      await mkdir(releaseDirectory, { recursive: true });
      await writeFile(join(releaseDirectory, "OpenDucktor-0.3.1-windows-x64.exe"), "installer");

      const error = await collectReleaseArtifacts({
        outputDirectory,
        platform: "windows",
        releaseDirectory,
      }).catch(caughtError);

      expect(error).toMatchObject({
        _tag: "ElectronOperationError",
        operation: "electron.package.collect-release-artifacts",
        path: releaseDirectory,
        platform: "windows",
      });
      if (!(error instanceof Error)) {
        throw new TypeError("Expected an Error instance.");
      }
      expect(error.message).toBe(
        "Electron update metadata is missing for windows; expected latest.yml.",
      );
    } finally {
      await rm(baseDirectory, { force: true, recursive: true });
    }
  });
});
