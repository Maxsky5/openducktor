import type {
  AgentSessionScope,
  HandoffLink,
  SideChat,
  SubagentLink,
} from "@openducktor/contracts";
import { agentSessionScopeForChat } from "@openducktor/core";
import {
  handoffLinkIdentities,
  matchesAgentSessionIdentity,
} from "../../lib/agent-session-identity";
import { sameItems } from "../../lib/same-items";
import type { AgentChatMessage, AgentSessionState } from "../../types/agent-orchestrator";
import { activeSideChatSession, childRef } from "../side-chat-model";
import { subagentMessagesOf } from "./subagent-activity";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import type { SubagentTreeRoot } from "./subagent-tree-status";

const sourceSessions = (
  links: readonly HandoffLink[],
  sessionScope: AgentSessionScope | null,
): AgentSessionTranscriptTarget[] =>
  links.map((link) => ({ ...handoffLinkIdentities(link).from, sessionScope }));

/** The earlier sessions of a chat whose runtime changed, oldest first. */
export const handoffSegments = (
  session: AgentSessionTranscriptTarget,
  links: readonly HandoffLink[] | undefined,
): AgentSessionTranscriptTarget[] => {
  const last = links?.at(-1);
  if (!links || !last || !matchesAgentSessionIdentity(session, handoffLinkIdentities(last).to)) {
    return [];
  }
  return sourceSessions(links, session.sessionScope ?? null);
};

const linkSegments = new WeakMap<SubagentLink, AgentSessionTranscriptTarget[]>();

/** The earlier sessions of an OpenDucktor subagent that changed its runtime, oldest first. */
export const handoffSessionsOf = (link: SubagentLink): AgentSessionTranscriptTarget[] => {
  let segments = linkSegments.get(link);
  if (!segments) {
    segments = sourceSessions(
      activeSideChatSession(link).links ?? [],
      agentSessionScopeForChat(link.child),
    );
    linkSegments.set(link, segments);
  }
  return segments;
};

/** The subagents of a side chat, or of an OpenDucktor subagent. */
export const sideChatSubagentRoot = (sideChat: SideChat): SubagentTreeRoot => {
  const { identity, record, links } = activeSideChatSession(sideChat);
  const chat = childRef(sideChat);
  return {
    workspaceId: chat.workspaceId,
    parent: {
      ...identity,
      runtimeProfileId: record.runtimeProfileId,
      sessionScope: agentSessionScopeForChat(chat),
    },
    chat,
    links,
  };
};

/**
 * Reads the subagent messages of live sessions. A session keeps its array while other messages
 * change, such as streamed text, so its level of the tree stays the same. The reader keeps no
 * transcript alive.
 */
export const createLiveSubagentReader = () => {
  const last = new WeakMap<AgentSessionTranscriptTarget, readonly AgentChatMessage[]>();
  return (
    session: AgentSessionTranscriptTarget,
    messages: AgentSessionState["messages"],
  ): readonly AgentChatMessage[] => {
    const next = subagentMessagesOf(messages);
    const previous = last.get(session);
    if (previous && sameItems(previous, next)) return previous;
    last.set(session, next);
    return next;
  };
};
