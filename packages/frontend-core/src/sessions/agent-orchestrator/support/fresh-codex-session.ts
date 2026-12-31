import { matchesAgentSessionIdentity } from "../../../lib/agent-session-identity";
import type { AgentSessionIdentity, AgentSessionState } from "../../../types/agent-orchestrator";
import { hasLoadedSessionHistory } from "../transcript/session-transcript-content";
import { isSessionSystemPromptMessage } from "./session-prompt";
import { isUnconfirmedUserMessage } from "../../../lib/unconfirmed-user-message";

/** Sending marks the session running before Codex accepts its first message. */
export const isFreshCodexSessionAwaitingKickoff = (session: AgentSessionState): boolean =>
  session.runtimeKind === "codex" &&
  (session.status === "starting" ||
    (session.status === "running" && session.pendingUserMessageStartedAt !== undefined)) &&
  session.livePresence !== "absent" &&
  hasLoadedSessionHistory(session) &&
  session.messages.externalSessionId === session.externalSessionId &&
  session.messages.items.every(
    (message) => isSessionSystemPromptMessage(message) || isUnconfirmedUserMessage(message),
  );

export const isMatchingFreshCodexSessionAwaitingKickoff = (
  session: AgentSessionState | null | undefined,
  identity: AgentSessionIdentity | null | undefined,
): boolean =>
  matchesAgentSessionIdentity(session, identity) && isFreshCodexSessionAwaitingKickoff(session);
