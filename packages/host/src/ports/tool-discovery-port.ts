import type { Effect } from "effect";
import type { HostDependencyError, HostValidationError } from "../effect/host-errors";

export type ToolDiscoveryId =
  | "antigravity"
  | "bun"
  | "claude"
  | "codex"
  | "git"
  | "githubCli"
  | "node"
  | "opencode";

export type ToolDiscoveryDetails = {
  readonly directories?: readonly string[];
  readonly executablePath?: string;
  readonly requiredSource?: boolean;
  readonly resolvedOverride?: string;
  readonly resolvedProvidedPath?: string;
};

export type ToolDiscoveryError =
  | HostDependencyError<ToolDiscoveryDetails>
  | HostValidationError<ToolDiscoveryDetails>;

export type ToolDiscoverySourceCategory =
  | "bundled_electron_resource"
  | "environment_override"
  | "provided_path"
  | "system_path";

export type ResolvedTool = {
  displayLabel: string;
  path: string;
  sourceCategory: ToolDiscoverySourceCategory;
};

export type ToolDiscoveryPort = {
  discoverTool(toolId: ToolDiscoveryId): Effect.Effect<ResolvedTool, ToolDiscoveryError>;
  resolveTool(toolId: ToolDiscoveryId): Effect.Effect<ResolvedTool, ToolDiscoveryError>;
  resolveToolPath(toolId: ToolDiscoveryId): Effect.Effect<string, ToolDiscoveryError>;
  validateToolPath(
    toolId: ToolDiscoveryId,
    executablePath: string,
  ): Effect.Effect<ResolvedTool, ToolDiscoveryError>;
};

export const discoverToolFresh = (port: ToolDiscoveryPort, toolId: ToolDiscoveryId) =>
  port.discoverTool(toolId);

export const validateExactToolPath = (
  port: Pick<ToolDiscoveryPort, "validateToolPath">,
  toolId: ToolDiscoveryId,
  executablePath: string,
) => port.validateToolPath(toolId, executablePath);
