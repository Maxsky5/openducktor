import type {
  AgentChatRef,
  AgentSessionScope,
  HandoffLink,
  LiveSubagentRun,
  SubagentLink,
} from "@openducktor/contracts";
import { agentSessionScopeForChat } from "@openducktor/core";
import {
  agentChatKey,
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

/** The OpenDucktor runs and links of each chat, by chat key. */
export const managedByChat = (
  runs: readonly LiveSubagentRun[],
  links: readonly SubagentLink[],
): Map<string, ManagedSubagentSource> => {
  const byChat = new Map<
    string,
    { runs: ManagedSubagentSource["runs"][number][]; links: SubagentLink[] }
  >();
  const entry = (chat: AgentChatRef) => {
    const key = agentChatKey(chat);
    let found = byChat.get(key);
    if (!found) {
      found = { runs: [], links: [] };
      byChat.set(key, found);
    }
    return found;
  };
  for (const item of runs) entry(item.parent).runs.push(item.run);
  for (const link of links) entry(link.parent).links.push(link);
  return byChat;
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
