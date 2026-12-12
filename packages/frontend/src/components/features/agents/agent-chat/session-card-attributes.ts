import { formatSessionId, type SessionKey } from "@openducktor/contracts";

export const WORKSPACE_ATTRIBUTE = "data-session-card-workspace" as const;
export const SESSION_ATTRIBUTE = "data-session-card-session" as const;

/** The attributes that let a session chip open the card of its session. */
export const sessionCardAttributes = (address: SessionKey) => ({
  [WORKSPACE_ATTRIBUTE]: address.workspaceId,
  [SESSION_ATTRIBUTE]: formatSessionId(address),
});
