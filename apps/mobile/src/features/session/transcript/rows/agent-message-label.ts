import type { SessionKey } from "@openducktor/contracts";
import type { SessionDirectoryLookup } from "@openducktor/frontend-core/queries/session-directory";
import { TOOLS_SENDER_NAME } from "@openducktor/frontend-core/sessions/messages/agent-chat-user-message-content";
import type {
  SessionToolLine,
  SessionToolStatus,
} from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import { SESSION_PLACEHOLDER_LABEL } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import { formatAgentDuration } from "@openducktor/frontend-core/sessions/transcript/format-agent-duration";

/**
 * The desktop `AgentParty`: the other side of a message between agents. It is the agent of
 * another session, or the OpenDucktor tools.
 */
export type AgentParty =
  | {
      kind: "session";
      /** The key of the session, or null for a value that names no session. */
      session: SessionKey | null;
      /** The title that the message holds, or the value that the call names. */
      label: string;
      /** The title that shows while the current title loads. */
      title: string | null;
    }
  | { kind: "tools" };

export const agentPartySession = (party: AgentParty): SessionKey | null =>
  party.kind === "session" ? party.session : null;

/**
 * The desktop `useAgentParty` title: the current title of the session, else the title that the
 * message holds. A session that a call names by its ID shows a placeholder until its title loads.
 */
export const agentPartyTitle = (party: AgentParty, lookup: SessionDirectoryLookup): string => {
  if (party.kind === "tools") return TOOLS_SENDER_NAME;
  if (lookup.status === "available") return lookup.entry.displayName;
  return party.title ?? (party.session ? SESSION_PLACEHOLDER_LABEL : party.label);
};

/** The desktop `previewLine`: the first line of a Markdown text without its marks. */
export const previewLine = (text: string): string =>
  (text.split("\n").find((line) => line.trim().length > 0) ?? "")
    .replace(/^\s*(?:[#>*-]+\s*)+/, "")
    .replace(/[`*_]/g, "")
    .trim();

/** The states of a wait: running, the reply, or why no reply came. */
export type ExchangeReply =
  | { kind: "waiting" }
  | { kind: "reply"; text: string; durationMs: number | null }
  | { kind: "none"; status: SessionToolStatus | null; detail: string | null };

/** What came back for a wait call. */
export const readExchangeReply = (
  line: SessionToolLine,
  durationMs: number | null,
): ExchangeReply => {
  if (line.isRunning) return { kind: "waiting" };
  if (line.message) return { kind: "reply", text: line.message.text, durationMs };
  return { kind: "none", status: line.status, detail: line.detail };
};

/** The desktop muted end of a line of a wait without a reply: the status and the host detail. */
export const noReplySummary = (reply: Extract<ExchangeReply, { kind: "none" }>): string =>
  [reply.status?.label, reply.detail].filter(Boolean).join(" · ");

const joinLabel = (parts: readonly (string | null | undefined)[]): string =>
  parts.filter((part): part is string => Boolean(part)).join(", ");

/** What a screen reader says for the line of a sent message. */
export const sentLineLabel = ({
  title,
  text,
  status,
  time,
}: {
  title: string;
  text: string;
  status: SessionToolStatus | null;
  time: string;
}): string => joinLabel([`Message to ${title}`, previewLine(text), status?.label, time]);

/** What a screen reader says for the line of a wait: running, the reply, or no reply. */
export const replyLineLabel = ({
  title,
  reply,
  time,
}: {
  title: string;
  reply: ExchangeReply;
  time: string;
}): string => {
  if (reply.kind === "waiting") return `Waiting for ${title} to reply`;
  if (reply.kind === "none")
    return joinLabel([`${title} did not reply`, noReplySummary(reply), time]);
  return joinLabel([
    `${title} replied`,
    previewLine(reply.text),
    reply.durationMs === null ? null : `after ${formatAgentDuration(reply.durationMs)}`,
    time,
  ]);
};
