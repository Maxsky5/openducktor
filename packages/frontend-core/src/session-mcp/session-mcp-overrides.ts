import {
  type AgentAssetMcpConnectionState,
  isManagedOdtMcpServerName,
  type SessionMcpOptionsTarget,
  type SessionMcpServerOption,
  type SessionMcpServerOverrides,
  type WorkspaceSessionLocation,
} from "@openducktor/contracts";

export const SESSION_MCP_CONNECTION_STATE_LABEL = {
  connected: "Connected",
  connecting: "Connecting",
  disabled: "Disabled",
  failed: "Failed",
  needs_sign_in: "Sign in",
  not_started: "Not started",
} as const satisfies Record<AgentAssetMcpConnectionState, string>;

export const SESSION_MCP_READ_ONLY_NOTE = "MCP servers cannot be changed after a session starts.";

/** Resolves the pre-start MCP options target folder for a new workspace session draft. */
export const resolveDraftMcpTarget = (options: {
  readonly location: WorkspaceSessionLocation;
  readonly existingWorktreeDirectory: string | null;
}): SessionMcpOptionsTarget => ({
  workingDirectory:
    options.location === "existing_worktree" ? options.existingWorktreeDirectory || null : null,
});

/** Removes reserved keys and returns undefined when no override entries remain. */
export const compactSessionMcpOverrides = (
  overrides: SessionMcpServerOverrides | null | undefined,
): SessionMcpServerOverrides | undefined => {
  if (!overrides) return undefined;
  const next: Record<string, boolean> = {};
  for (const [name, enabled] of Object.entries(overrides)) {
    if (isManagedOdtMcpServerName(name) || name.length === 0) continue;
    next[name] = enabled;
  }
  return Object.keys(next).length > 0 ? next : undefined;
};

/** Counts explicit per-session override entries. */
export const countSessionMcpOverrides = (
  overrides: SessionMcpServerOverrides | null | undefined,
): number => {
  const compacted = compactSessionMcpOverrides(overrides);
  return compacted ? Object.keys(compacted).length : 0;
};

/** Returns the planned enabled state for one server row given the current override map. */
export const effectiveSessionMcpEnabled = (
  overrides: SessionMcpServerOverrides | null | undefined,
  option: Pick<SessionMcpServerOption, "name" | "defaultEnabled" | "lockedReason">,
): boolean => {
  if (option.lockedReason !== null) return option.defaultEnabled;
  return overrides?.[option.name] ?? option.defaultEnabled;
};

/** Toggles one server in the override map, removing entries that match `option.defaultEnabled`. */
export const toggleSessionMcpOverride = (
  overrides: SessionMcpServerOverrides | null | undefined,
  option: Pick<SessionMcpServerOption, "name" | "defaultEnabled" | "lockedReason">,
  nextEnabled: boolean,
): SessionMcpServerOverrides | undefined => {
  if (option.lockedReason !== null || isManagedOdtMcpServerName(option.name)) {
    return compactSessionMcpOverrides(overrides);
  }
  const next: SessionMcpServerOverrides = { ...compactSessionMcpOverrides(overrides) };
  if (nextEnabled === option.defaultEnabled) {
    delete next[option.name];
  } else {
    next[option.name] = nextEnabled;
  }
  return compactSessionMcpOverrides(next);
};

export const sameSessionMcpOverrides = (
  left: SessionMcpServerOverrides | null | undefined,
  right: SessionMcpServerOverrides | null | undefined,
): boolean => {
  const a = compactSessionMcpOverrides(left);
  const b = compactSessionMcpOverrides(right);
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  return aKeys.length === Object.keys(b).length && aKeys.every((key) => a[key] === b[key]);
};
