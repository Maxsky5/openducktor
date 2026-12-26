import { describe, expect, test } from "bun:test";
import path from "node:path";
import {
  resolveWebRuntimeDistribution,
  WEB_PACKAGE_MCP_ENTRYPOINT,
} from "./web-runtime-distribution";

describe("resolveWebRuntimeDistribution", () => {
  test("uses the relay of the build for web dev mode", () => {
    expect(
      resolveWebRuntimeDistribution({
        packageRoot: "/repo/packages/openducktor-web",
        workspaceMode: true,
        workspaceRoot: "/repo",
        platform: "linux",
        arch: "arm64",
      }),
    ).toMatchObject({
      mode: "artifact",
      mcpLauncher: {
        kind: "executable",
        executablePath: path.join(
          "/repo/packages/openducktor-web",
          "dist",
          "native",
          "openducktor-mcp.linux-arm64",
        ),
      },
    });
  });

  test("requires an explicit workspace root in web dev mode", () => {
    const resolveDistribution = () =>
      resolveWebRuntimeDistribution({
        packageRoot: "/repo/packages/openducktor-web",
        workspaceMode: true,
      });
    expect(resolveDistribution).toThrow(
      "OpenDucktor web workspace mode requires a workspace root.",
    );
    expect(resolveDistribution).toThrow(expect.objectContaining({ _tag: "WebValidationError" }));
  });

  test("rejects a blank workspace root in web dev mode", () => {
    expect(() =>
      resolveWebRuntimeDistribution({
        packageRoot: "/repo/packages/openducktor-web",
        workspaceMode: true,
        workspaceRoot: " ",
      }),
    ).toThrow("workspaceRoot cannot be empty.");
  });

  test("uses the relay of the npm package on each listed platform", () => {
    const distribution = resolveWebRuntimeDistribution({
      packageRoot: "/tmp/npx/@openducktor/web",
      workspaceMode: false,
      platform: "win32",
      arch: "x64",
    });
    expect(distribution).toMatchObject({
      mcpLauncher: {
        kind: "executable",
        executablePath: path.join(
          "/tmp/npx/@openducktor/web",
          "dist",
          "native",
          "openducktor-mcp.win32-x64.exe",
        ),
      },
    });
  });

  test("uses the package MCP entrypoint on a platform without a relay", () => {
    const mcpEntrypoint = path.join(
      "/tmp/npx/@openducktor/web",
      "dist",
      WEB_PACKAGE_MCP_ENTRYPOINT,
    );

    const distribution = resolveWebRuntimeDistribution({
      packageRoot: "/tmp/npx/@openducktor/web",
      workspaceMode: false,
      workspaceRoot: "/repo/that/must/not/be/used",
      platform: "freebsd",
      arch: "x64",
    });

    expect(distribution).toMatchObject({
      mode: "artifact",
      mcpLauncher: {
        kind: "toolScript",
        scriptPath: mcpEntrypoint,
        toolId: "node",
      },
    });
    expect("bundledToolBinDirs" in distribution).toBe(false);
  });
});
