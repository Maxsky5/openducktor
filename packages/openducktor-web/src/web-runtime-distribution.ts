import path from "node:path";
import { createArtifactRuntimeDistribution, type HostRuntimeDistribution } from "@openducktor/host";
import { hasMcpRelay, mcpRelayFileName } from "@openducktor/mcp-relay";
import { Effect } from "effect";
import {
  errorMessage,
  runWebSyncBoundary,
  WebValidationError,
} from "@openducktor/remote-host/effect/web-errors";

export type ResolveWebRuntimeDistributionInput = {
  packageRoot: string;
  workspaceMode: boolean;
  workspaceRoot?: string;
  platform?: NodeJS.Platform;
  arch?: string;
};

export const WEB_PACKAGE_MCP_ENTRYPOINT = "openducktor-mcp.js";

export const resolveWebRuntimeDistributionEffect = ({
  packageRoot,
  workspaceMode,
  workspaceRoot,
  platform = process.platform,
  arch = process.arch,
}: ResolveWebRuntimeDistributionInput): Effect.Effect<
  HostRuntimeDistribution,
  WebValidationError
> =>
  Effect.gen(function* () {
    if (workspaceMode) {
      if (!workspaceRoot) {
        return yield* new WebValidationError({
          message: "OpenDucktor web workspace mode requires a workspace root.",
          field: "workspaceRoot",
        });
      }
      if (!workspaceRoot.trim()) {
        return yield* new WebValidationError({
          message: "workspaceRoot cannot be empty.",
          field: "workspaceRoot",
        });
      }
    }

    const mcpEntrypoint = path.join(packageRoot, "dist", WEB_PACKAGE_MCP_ENTRYPOINT);
    const relay = path.join(packageRoot, "dist", "native", mcpRelayFileName(platform, arch));
    return yield* Effect.try({
      try: () =>
        createArtifactRuntimeDistribution({
          mcpLauncher: hasMcpRelay(platform, arch)
            ? { kind: "executable", executablePath: relay }
            : { kind: "toolScript", scriptPath: mcpEntrypoint, toolId: "node" },
        }),
      catch: (cause) =>
        new WebValidationError({
          field: "packageRoot",
          message: errorMessage(cause),
          cause,
          details: { mcpEntrypoint, packageRoot },
        }),
    });
  });

export const resolveWebRuntimeDistribution = (
  input: ResolveWebRuntimeDistributionInput,
): HostRuntimeDistribution => runWebSyncBoundary(resolveWebRuntimeDistributionEffect(input));
