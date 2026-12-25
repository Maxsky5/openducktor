import type { Stats } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { hasMcpRelay, localMcpRelayPath } from "@openducktor/mcp-relay";
import { resolveUserPath } from "@openducktor/path-support";
import { Effect } from "effect";
import {
  HostDependencyError,
  HostValidationError,
  toHostPathStatError,
} from "../../effect/host-errors";
import { isExecutableCommandFile } from "../../infrastructure/process/process-command-resolution";
import type { ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import type {
  ArtifactRuntimeDistribution,
  HostRuntimeDistribution,
  SourceRuntimeDistribution,
} from "../runtimes/runtime-distribution";

export type ResolveOpenDucktorMcpCommandInput = {
  runtimeDistribution: HostRuntimeDistribution;
  toolDiscovery: ToolDiscoveryPort;
  platform?: NodeJS.Platform;
  arch?: string;
};
const isFile = (path: string) =>
  Effect.tryPromise({
    try: () => stat(path),
    catch: (cause) => toHostPathStatError(cause, "openducktorMcpCommand.statFile", path),
  }).pipe(
    Effect.map((stats) => stats.isFile()),
    Effect.catchTag("HostPathNotFoundError", () => Effect.succeed(false)),
  );
const isDirectory = (path: string) =>
  Effect.tryPromise({
    try: () => stat(path),
    catch: (cause) => toHostPathStatError(cause, "openducktorMcpCommand.statDirectory", path),
  }).pipe(
    Effect.map((stats) => stats.isDirectory()),
    Effect.catchTag("HostPathNotFoundError", () => Effect.succeed(false)),
  );
const isWorkspaceRootCandidate = (path: string) =>
  Effect.gen(function* () {
    return (
      (yield* isFile(join(path, "bun.lock"))) &&
      (yield* isFile(join(path, "package.json"))) &&
      (yield* isDirectory(join(path, "apps"))) &&
      (yield* isDirectory(join(path, "packages")))
    );
  });
const statPath = (path: string, operation: string) =>
  Effect.tryPromise({
    try: () => stat(path),
    catch: (cause) => toHostPathStatError(cause, operation, path),
  });

const nonFileDescription = (stats: Stats): string =>
  stats.isDirectory() ? "directory" : "non-file path";

const resolveWorkspaceRoot = (runtimeDistribution: SourceRuntimeDistribution) =>
  Effect.gen(function* () {
    const workspaceRoot = resolve(
      resolveUserPath(runtimeDistribution.workspaceRoot, {
        resolveHomeDir: homedir,
        joinHomePath: (homeDir, relativePath) => resolve(homeDir, relativePath),
      }),
    );
    if (!(yield* isWorkspaceRootCandidate(workspaceRoot))) {
      return yield* Effect.fail(
        new HostValidationError({
          field: "runtimeDistribution.workspaceRoot",
          message: "Runtime source distribution does not point to an OpenDucktor workspace root.",
          details: { workspaceRoot },
        }),
      );
    }
    return workspaceRoot;
  });

const REINSTALL = "Install OpenDucktor again to restore this file.";

const resolveExecutablePath = (path: string, field: string) =>
  Effect.gen(function* () {
    const resolvedPath = resolve(
      resolveUserPath(path, {
        resolveHomeDir: homedir,
        joinHomePath: (homeDir, relativePath) => resolve(homeDir, relativePath),
      }),
    );
    const stats = yield* statPath(resolvedPath, "openducktorMcpCommand.statExecutable").pipe(
      Effect.catchTag("HostPathNotFoundError", () =>
        Effect.fail(
          new HostValidationError({
            field,
            message: `Runtime artifact distribution MCP launcher points to a missing file: ${resolvedPath}. ${REINSTALL}`,
            details: { resolvedPath },
          }),
        ),
      ),
    );
    if (!stats.isFile()) {
      return yield* Effect.fail(
        new HostValidationError({
          field,
          message: `Runtime artifact distribution MCP launcher points to a ${nonFileDescription(
            stats,
          )}, not an executable file: ${resolvedPath}. ${REINSTALL}`,
          details: { resolvedPath },
        }),
      );
    }
    if (!(yield* isExecutableCommandFile(resolvedPath))) {
      return yield* Effect.fail(
        new HostValidationError({
          field,
          message: `Runtime artifact distribution MCP launcher points to a non-executable file: ${resolvedPath}. ${REINSTALL}`,
          details: { resolvedPath },
        }),
      );
    }
    return resolvedPath;
  });

const resolveRequiredFile = (path: string, field: string) =>
  Effect.gen(function* () {
    const resolvedPath = resolve(
      resolveUserPath(path, {
        resolveHomeDir: homedir,
        joinHomePath: (homeDir, relativePath) => resolve(homeDir, relativePath),
      }),
    );
    const stats = yield* statPath(resolvedPath, "openducktorMcpCommand.statRequiredFile").pipe(
      Effect.catchTag("HostPathNotFoundError", () =>
        Effect.fail(
          new HostValidationError({
            field,
            message: `Runtime artifact distribution MCP launcher requires a missing file: ${resolvedPath}`,
            details: { resolvedPath },
          }),
        ),
      ),
    );
    if (!stats.isFile()) {
      return yield* Effect.fail(
        new HostValidationError({
          field,
          message: `Runtime artifact distribution MCP launcher requires a regular file but received a ${nonFileDescription(
            stats,
          )}: ${resolvedPath}`,
          details: { resolvedPath },
        }),
      );
    }
    return resolvedPath;
  });

const unsupportedArtifactMcpLauncher = (launcher: { kind?: unknown }) =>
  Effect.fail(
    new HostValidationError({
      field: "runtimeDistribution.mcpLauncher.kind",
      message: `Unsupported runtime artifact MCP launcher kind: ${String(launcher.kind)}`,
    }),
  );

const resolveArtifactCommand = (
  runtimeDistribution: ArtifactRuntimeDistribution,
  toolDiscovery: ToolDiscoveryPort,
) =>
  Effect.gen(function* () {
    const { mcpLauncher } = runtimeDistribution;
    switch (mcpLauncher.kind) {
      case "executable":
        return [
          yield* resolveExecutablePath(
            mcpLauncher.executablePath,
            "runtimeDistribution.mcpLauncher.executablePath",
          ),
        ];
      case "toolScript": {
        const scriptPath = yield* resolveRequiredFile(
          mcpLauncher.scriptPath,
          "runtimeDistribution.mcpLauncher.scriptPath",
        );
        const toolExecutable = yield* toolDiscovery.resolveToolPath(mcpLauncher.toolId);
        return [toolExecutable, scriptPath];
      }
    }

    return yield* unsupportedArtifactMcpLauncher(mcpLauncher);
  });

export const resolveOpenDucktorMcpCommand = ({
  runtimeDistribution,
  toolDiscovery,
  platform = process.platform,
  arch = process.arch,
}: ResolveOpenDucktorMcpCommandInput) =>
  Effect.gen(function* () {
    if (runtimeDistribution.mode === "artifact") {
      return yield* resolveArtifactCommand(runtimeDistribution, toolDiscovery);
    }
    const workspaceRoot = yield* resolveWorkspaceRoot(runtimeDistribution);
    if (hasMcpRelay(platform, arch)) {
      const relay = localMcpRelayPath(workspaceRoot, platform);
      if (yield* isFile(relay)) return [relay];
      return yield* new HostDependencyError({
        dependency: "openducktor-mcp",
        operation: "openducktorMcpCommand.resolveOpenDucktorMcpCommand",
        message: `Missing OpenDucktor MCP relay at ${relay}. Run \`bun run --filter @openducktor/mcp-relay build\`.`,
        details: { relay },
      });
    }
    const entrypoint = join(workspaceRoot, "packages", "openducktor-mcp", "src", "index.ts");
    if (!(yield* isFile(entrypoint))) {
      return yield* Effect.fail(
        new HostDependencyError({
          dependency: "openducktor-mcp",
          operation: "openducktorMcpCommand.resolveOpenDucktorMcpCommand",
          message: `Missing OpenDucktor MCP entrypoint at ${entrypoint}.`,
          details: { entrypoint },
        }),
      );
    }
    const bunExecutable = yield* toolDiscovery.resolveToolPath("bun").pipe(
      Effect.catchTag("HostDependencyError", (cause) =>
        Effect.fail(
          new HostDependencyError({
            dependency: "bun",
            operation: "openducktorMcpCommand.resolveOpenDucktorMcpCommand",
            message: "OpenDucktor MCP workspace execution requires bun.",
            cause,
          }),
        ),
      ),
    );
    return [bunExecutable, entrypoint];
  });

/**
 * The paths that identify an OpenDucktor MCP server among live processes: the last part of its
 * command, which is the MCP relay or the MCP script. The command stays the same while
 * the host runs, so the first resolved value serves every later read. A failed read stays a
 * failure, because MCP servers that runtimes started earlier can still run.
 */
export const createOpenDucktorMcpLaunchPaths = (input: ResolveOpenDucktorMcpCommandInput) => {
  let resolved: readonly string[] | null = null;
  return Effect.suspend(() =>
    resolved
      ? Effect.succeed(resolved)
      : resolveOpenDucktorMcpCommand(input).pipe(
          Effect.map((command) => {
            resolved = command.slice(-1);
            return resolved;
          }),
        ),
  );
};
