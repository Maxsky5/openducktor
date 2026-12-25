import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { SystemCommandPort } from "../../ports/system-command-port";
import type { ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import {
  createArtifactRuntimeDistribution,
  createSourceRuntimeDistribution,
} from "../runtimes/runtime-distribution";
import { createToolDiscoveryAdapter } from "../system/tool-discovery";
import {
  createOpenDucktorMcpLaunchPaths,
  resolveOpenDucktorMcpCommand,
} from "./openducktor-mcp-command";

const testIfUnixModeIsAvailable = process.platform === "win32" ? test.skip : test;

const createSystemCommands = (bunAvailable = true): SystemCommandPort => ({
  resolveCommandPath(command) {
    return Effect.succeed(command === "bun" && bunAvailable ? command : null);
  },
  versionCommand() {
    return Effect.succeed(null);
  },
  runCommandAllowFailure() {
    return Effect.succeed({ ok: true, stdout: "", stderr: "" });
  },
});
const createToolDiscovery = (bunAvailable = true): ToolDiscoveryPort =>
  createToolDiscoveryAdapter({
    systemCommands: createSystemCommands(bunAvailable),
  });
const createWorkspaceRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "odt-mcp-command-"));
  await mkdir(join(root, "apps"));
  await mkdir(join(root, "packages", "openducktor-mcp", "src"), { recursive: true });
  await writeFile(join(root, "bun.lock"), "");
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "openducktor" }));
  await writeFile(join(root, "packages", "openducktor-mcp", "src", "index.ts"), "");
  await mkdir(join(root, "packages", "mcp-relay", "native"), { recursive: true });
  return root;
};
const expectArtifactMcpCommandRejected = async (
  sidecar: string,
  expectedMessage: string,
): Promise<void> => {
  await expect(
    Effect.runPromise(
      resolveOpenDucktorMcpCommand({
        runtimeDistribution: createArtifactRuntimeDistribution({
          mcpLauncher: {
            kind: "executable",
            executablePath: sidecar,
          },
        }),
        toolDiscovery: createToolDiscovery(),
      }),
    ),
  ).rejects.toThrow(expectedMessage);
};
describe("resolveOpenDucktorMcpCommand", () => {
  test("uses an executable MCP artifact launcher from the runtime distribution", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-mcp-sidecar-"));
    const sidecar = join(
      root,
      process.platform === "win32" ? "openducktor-mcp.cmd" : "openducktor-mcp",
    );
    await writeFile(sidecar, "#!/bin/sh\nexit 0\n");
    await chmod(sidecar, 0o755);
    await expect(
      Effect.runPromise(
        resolveOpenDucktorMcpCommand({
          runtimeDistribution: createArtifactRuntimeDistribution({
            mcpLauncher: {
              kind: "executable",
              executablePath: sidecar,
            },
          }),
          toolDiscovery: createToolDiscovery(false),
        }),
      ),
    ).resolves.toEqual([sidecar]);
  });
  test("fails fast when the artifact MCP command is missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-mcp-missing-sidecar-"));
    const sidecar = join(root, "openducktor-mcp");

    await expectArtifactMcpCommandRejected(
      sidecar,
      "Runtime artifact distribution MCP launcher points to a missing file",
    );
  });
  test("validates an artifact MCP script before resolving its runner tool", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-mcp-missing-required-file-"));
    const mcpEntrypoint = join(root, "openducktor-mcp.js");

    await expect(
      Effect.runPromise(
        resolveOpenDucktorMcpCommand({
          runtimeDistribution: createArtifactRuntimeDistribution({
            mcpLauncher: {
              kind: "toolScript",
              scriptPath: mcpEntrypoint,
              toolId: "bun",
            },
          }),
          toolDiscovery: createToolDiscovery(false),
        }),
      ),
    ).rejects.toThrow("Runtime artifact distribution MCP launcher requires a missing file");
  });
  test("fails fast when an artifact MCP command dependency is a directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-mcp-directory-required-file-"));
    const mcpEntrypoint = join(root, "openducktor-mcp.js");
    await mkdir(mcpEntrypoint);

    await expect(
      Effect.runPromise(
        resolveOpenDucktorMcpCommand({
          runtimeDistribution: createArtifactRuntimeDistribution({
            mcpLauncher: {
              kind: "toolScript",
              scriptPath: mcpEntrypoint,
              toolId: "bun",
            },
          }),
          toolDiscovery: createToolDiscovery(),
        }),
      ),
    ).rejects.toThrow(
      "Runtime artifact distribution MCP launcher requires a regular file but received a directory",
    );
  });
  test("uses tool discovery for artifact script launchers", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-mcp-bun-script-"));
    const mcpEntrypoint = join(root, "openducktor-mcp.js");
    await writeFile(mcpEntrypoint, "#!/usr/bin/env bun\n");

    await expect(
      Effect.runPromise(
        resolveOpenDucktorMcpCommand({
          runtimeDistribution: createArtifactRuntimeDistribution({
            mcpLauncher: {
              kind: "toolScript",
              scriptPath: mcpEntrypoint,
              toolId: "bun",
            },
          }),
          toolDiscovery: {
            discoverTool: (toolId) =>
              Effect.succeed({
                displayLabel: "Test tool",
                path: `/resolved/${toolId}`,
                sourceCategory: "provided_path",
              }),
            resolveTool: (toolId) =>
              Effect.succeed({
                displayLabel: "Test tool",
                path: `/resolved/${toolId}`,
                sourceCategory: "provided_path",
              }),
            resolveToolPath: (toolId) => Effect.succeed(`/resolved/${toolId}`),
            validateToolPath: (toolId, executablePath) =>
              Effect.succeed({
                displayLabel: `Saved ${toolId}`,
                path: executablePath,
                sourceCategory: "provided_path",
              }),
          },
        }),
      ),
    ).resolves.toEqual(["/resolved/bun", mcpEntrypoint]);
  });
  test("fails fast through tool discovery when an artifact script launcher tool is unavailable", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-mcp-missing-tool-script-"));
    const mcpEntrypoint = join(root, "openducktor-mcp.js");
    await writeFile(mcpEntrypoint, "#!/usr/bin/env bun\n");

    await expect(
      Effect.runPromise(
        resolveOpenDucktorMcpCommand({
          runtimeDistribution: createArtifactRuntimeDistribution({
            mcpLauncher: {
              kind: "toolScript",
              scriptPath: mcpEntrypoint,
              toolId: "bun",
            },
          }),
          toolDiscovery: createToolDiscovery(false),
        }),
      ),
    ).rejects.toThrow("bun not found");
  });
  testIfUnixModeIsAvailable(
    "fails fast when the artifact MCP command is not executable",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "odt-mcp-non-executable-sidecar-"));
      const sidecar = join(root, "openducktor-mcp");
      await writeFile(sidecar, "#!/bin/sh\nexit 0\n");
      await chmod(sidecar, 0o644);

      await expectArtifactMcpCommandRejected(
        sidecar,
        "Runtime artifact distribution MCP launcher points to a non-executable file",
      );
    },
  );
  test("fails fast when the artifact MCP command is a directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "odt-mcp-directory-sidecar-"));
    const sidecar = join(root, "openducktor-mcp");
    await mkdir(sidecar);
    await chmod(sidecar, 0o755);

    await expectArtifactMcpCommandRejected(
      sidecar,
      "Runtime artifact distribution MCP launcher points to a directory, not an executable file",
    );
  });
  test("resolves the relay of a source runtime distribution", async () => {
    const root = await createWorkspaceRoot();
    const relay = join(root, "packages", "mcp-relay", "native", "openducktor-mcp");
    const resolveCommand = () =>
      Effect.runPromise(
        resolveOpenDucktorMcpCommand({
          runtimeDistribution: createSourceRuntimeDistribution(root),
          toolDiscovery: createToolDiscovery(),
          platform: "linux",
          arch: "arm64",
        }),
      );
    await expect(resolveCommand()).rejects.toThrow(
      `Missing OpenDucktor MCP relay at ${relay}. Run \`bun run --filter @openducktor/mcp-relay build\`.`,
    );
    await writeFile(relay, "");
    await expect(resolveCommand()).resolves.toEqual([relay]);
  });
  test("resolves the workspace MCP entrypoint on a platform without a relay", async () => {
    const root = await createWorkspaceRoot();
    await expect(
      Effect.runPromise(
        resolveOpenDucktorMcpCommand({
          runtimeDistribution: createSourceRuntimeDistribution(root),
          toolDiscovery: createToolDiscovery(),
          platform: "freebsd",
        }),
      ),
    ).resolves.toEqual(["bun", join(root, "packages", "openducktor-mcp", "src", "index.ts")]);
  });
  test("fails fast when workspace execution is selected but bun is unavailable", async () => {
    const root = await createWorkspaceRoot();
    await expect(
      Effect.runPromise(
        resolveOpenDucktorMcpCommand({
          runtimeDistribution: createSourceRuntimeDistribution(root),
          platform: "freebsd",
          toolDiscovery: createToolDiscovery(false),
        }),
      ),
    ).rejects.toThrow("OpenDucktor MCP workspace execution requires bun.");
  });
  test("preserves validation errors from Bun discovery", async () => {
    const root = await createWorkspaceRoot();
    const result = await Effect.runPromise(
      Effect.result(
        resolveOpenDucktorMcpCommand({
          runtimeDistribution: createSourceRuntimeDistribution(root),
          platform: "freebsd",
          toolDiscovery: {
            discoverTool: () =>
              Effect.fail(
                new HostValidationError({
                  field: "OPENDUCKTOR_BUN_PATH",
                  message: "Configured bun override is invalid.",
                }),
              ),
            resolveTool: () =>
              Effect.fail(
                new HostValidationError({
                  field: "OPENDUCKTOR_BUN_PATH",
                  message: "Configured bun override is invalid.",
                }),
              ),
            resolveToolPath: () =>
              Effect.fail(
                new HostValidationError({
                  field: "OPENDUCKTOR_BUN_PATH",
                  message: "Configured bun override is invalid.",
                }),
              ),
            validateToolPath: () =>
              Effect.fail(
                new HostValidationError({
                  field: "OPENDUCKTOR_BUN_PATH",
                  message: "Configured bun override is invalid.",
                }),
              ),
          },
        }),
      ),
    );

    expect(result._tag).toBe("Failure");
    if (result._tag !== "Failure") {
      return;
    }
    expect(result.failure).toBeInstanceOf(HostValidationError);
    expect(result.failure.message).toBe("Configured bun override is invalid.");
  });
});

describe("createOpenDucktorMcpLaunchPaths", () => {
  test("keeps the first resolved script and reports a failure before that", async () => {
    const root = await createWorkspaceRoot();
    let bunAvailable = false;
    const toolDiscovery = createToolDiscoveryAdapter({
      systemCommands: {
        ...createSystemCommands(),
        resolveCommandPath: (command) =>
          Effect.succeed(command === "bun" && bunAvailable ? command : null),
      },
    });
    const launchPaths = createOpenDucktorMcpLaunchPaths({
      runtimeDistribution: createSourceRuntimeDistribution(root),
      platform: "freebsd",
      toolDiscovery,
    });

    await expect(Effect.runPromise(launchPaths)).rejects.toThrow("bun");
    bunAvailable = true;
    const script = join(root, "packages", "openducktor-mcp", "src", "index.ts");
    expect(await Effect.runPromise(launchPaths)).toEqual([script]);
    bunAvailable = false;
    expect(await Effect.runPromise(launchPaths)).toEqual([script]);
  });
});
