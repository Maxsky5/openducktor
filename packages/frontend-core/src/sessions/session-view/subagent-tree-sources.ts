import type { AgentSessionScope, HandoffLink, SubagentLink } from "@openducktor/contracts";
import { agentSessionScopeForChat } from "@openducktor/core";
import {
  handoffLinkIdentities,
  matchesAgentSessionIdentity,
} from "../../lib/agent-session-identity";
import { sameItems } from "../../lib/same-items";
import type { AgentChatMessage, AgentSessionState } from "../../types/agent-orchestrator";
import { activeSideChatSession } from "../side-chat-model";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import type { ManagedSubagentSource } from "./subagent-tree";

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

const NO_LINKS: readonly SubagentLink[] = [];

/**
 * Reads the OpenDucktor runs and links of one chat. A chat whose runs and links did not change
 * keeps its source, so its level of the tree stays the same while other chats change.
 */
export const createManagedSubagentReader = () => {
  const last = new Map<string, ManagedSubagentSource>();
  return (
    chatKey: string,
    runs: ManagedSubagentSource["runs"],
    links: ManagedSubagentSource["links"] = NO_LINKS,
  ): ManagedSubagentSource | null => {
    if (runs.length === 0 && links.length === 0) return null;
    const previous = last.get(chatKey);
    if (previous && previous.runs === runs && sameItems(previous.links, links)) return previous;
    const source = { runs, links };
    last.set(chatKey, source);
    return source;
  };
};

/** The subagent messages of each version of a transcript. */
const subagentsByMessages = new WeakMap<
  AgentSessionState["messages"],
  readonly AgentChatMessage[]
>();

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
    let subagents = subagentsByMessages.get(messages);
    if (!subagents) {
      const next = messages.items.filter((message) => message.meta?.kind === "subagent");
      const previous = last.get(session);
      subagents = previous && sameItems(previous, next) ? previous : next;
      subagentsByMessages.set(messages, subagents);
      last.set(session, subagents);
    }
    return subagents;
  };
};
