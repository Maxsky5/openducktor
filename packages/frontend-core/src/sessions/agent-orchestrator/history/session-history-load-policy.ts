import type { SessionHistoryFailure } from "@openducktor/contracts";
import type { AgentSessionState } from "../../../types/agent-orchestrator";
import { hasLoadedSessionHistory } from "../transcript/session-transcript-content";
import { isFreshCodexSessionAwaitingKickoff } from "../support/fresh-codex-session";

/**
 * Whether a history read of the session can run without the user: its history was not read or is
 * stale, no read failed, and it is not a fresh Codex session that waits for its kickoff. A failed
 * read waits for the user, who opens the session or selects Retry.
 */
export const needsSessionHistoryRead = (session: AgentSessionState): boolean =>
  (session.historyLoadState === "not_requested" || session.historyLoadState === "stale") &&
  session.historyLoadFailure == null &&
  !isFreshCodexSessionAwaitingKickoff(session);

export const claimSessionHistoryLoad = (session: AgentSessionState): AgentSessionState | null => {
  if (
    session.historyLoadState === "loading" ||
    session.historyLoadState === "refreshing" ||
    (session.historyLoadState === "loaded" && session.historyLoadFailure == null)
  ) {
    return null;
  }
  return {
    ...session,
    historyLoadState: hasLoadedSessionHistory(session) ? "refreshing" : "loading",
    historyLoadFailure: null,
  };
};

export const abandonSessionHistoryLoad = (session: AgentSessionState): AgentSessionState => {
  if (session.historyLoadState === "refreshing") {
    return { ...session, historyLoadState: "stale" };
  }
  return session.historyLoadState === "loading"
    ? { ...session, historyLoadState: "not_requested" }
    : session;
};

export const failSessionHistoryLoad = (
  session: AgentSessionState,
  failure: SessionHistoryFailure,
): AgentSessionState => ({
  ...session,
  historyLoadState: hasLoadedSessionHistory(session) ? "stale" : "failed",
  historyLoadFailure: failure,
});
