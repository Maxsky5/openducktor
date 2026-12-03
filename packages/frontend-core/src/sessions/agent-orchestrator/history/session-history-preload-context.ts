import { createContext } from "react";
import type { AgentSessionIdentity } from "../../../types/agent-orchestrator";

/**
 * Starts the history read of a session before it opens (see `useSessionHistoryPreload`). It is
 * optional: a session entry without it opens the session as usual.
 */
export const SessionHistoryPreloadContext = createContext<
  ((identity: AgentSessionIdentity) => void) | null
>(null);
