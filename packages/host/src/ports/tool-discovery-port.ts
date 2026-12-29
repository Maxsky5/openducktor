import type { Effect } from "effect";
import type { HostDependencyError, HostValidationError } from "../effect/host-errors";

export type ToolDiscoveryId = "antigravity" | "claude" | "codex" | "git" | "githubCli" | "opencode";

export type ToolDiscoveryError = HostDependencyError | HostValidationError;

export type ToolDiscoverySourceCategory = "environment_override" | "provided_path" | "system_path";

export type ResolvedTool = {
  displayLabel: string;
  path: string;
  sourceCategory: ToolDiscoverySourceCategory;
};

export type ToolDiscoveryPort = {
  /** Searches again on each call. It does not use the paths that `resolveToolPath` keeps. */
  discoverTool(toolId: ToolDiscoveryId): Effect.Effect<ResolvedTool, ToolDiscoveryError>;
  resolveToolPath(toolId: ToolDiscoveryId): Effect.Effect<string, ToolDiscoveryError>;
  validateToolPath(
    toolId: ToolDiscoveryId,
    executablePath: string,
  ): Effect.Effect<ResolvedTool, ToolDiscoveryError>;
};
