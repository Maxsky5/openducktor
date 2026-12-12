import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";

export type ReadSessionSnapshot = (identity: AgentSessionIdentity) => AgentSessionState | null;

export const requireWorkspaceId = (workspaceId: string | null): string => {
  if (!workspaceId) {
    throw new Error("Select a workspace before changing a session.");
  }
  return workspaceId;
};

export const requireLoadedSession = (
  readSessionSnapshot: ReadSessionSnapshot,
  identity: AgentSessionIdentity,
): AgentSessionState => {
  const session = readSessionSnapshot(identity);
  if (!session) {
    throw new Error(`Session '${identity.externalSessionId}' is not loaded.`);
  }
  return session;
};
