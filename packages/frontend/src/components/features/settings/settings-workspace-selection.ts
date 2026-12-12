import type { SettingsSnapshot } from "@openducktor/contracts";

export type SettingsWorkspaceSelectionPolicy =
  | { kind: "preferred"; workspaceId: string | null }
  | { kind: "required"; workspaceId: string | null };

export const chooseInitialSettingsWorkspaceId = (
  snapshot: SettingsSnapshot,
  policy: SettingsWorkspaceSelectionPolicy,
): string | null => {
  const workspaceIds = Object.keys(snapshot.workspaces).sort();
  if (policy.workspaceId && snapshot.workspaces[policy.workspaceId]) {
    return policy.workspaceId;
  }

  if (policy.kind === "required") {
    return null;
  }

  return workspaceIds[0] ?? null;
};
